import { describe, it, expect, vi, beforeEach } from "vitest";
import { type Project, type Task, type CliRequest, type TaskDialogSubject } from "../../shared/types";
import { existsSync } from "node:fs";

// ---- Mocks (same boundary set as cli-socket-handlers.test.ts) ----

vi.mock("../data", () => ({
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(async () => []),
	getProject: vi.fn(),
	loadTasks: vi.fn(),
	getTask: vi.fn(),
	addTask: vi.fn(),
	updateTask: vi.fn(),
	updateTaskWith: vi.fn(),
	updateProject: vi.fn(),
}));

vi.mock("../git", () => ({
	createWorktree: vi.fn(),
	removeWorktree: vi.fn(),
}));

vi.mock("../pty-server", () => ({
	destroySession: vi.fn(),
}));

vi.mock("../rpc-handlers/tmux-pty", () => ({
	runDevServer: vi.fn(),
	stopDevServer: vi.fn(),
	restartDevServer: vi.fn(),
	getDevServerStatus: vi.fn(),
}));

vi.mock("../rpc-handlers", () => {
	const ACTIVE = ["in-progress", "user-questions", "review-by-user", "review-by-ai"];
	const moveTask = vi.fn();
	return {
		isActive: vi.fn((status: string) => ACTIVE.includes(status)),
		activateTask: vi.fn(),
		moveTask,
		moveTaskIf: vi.fn(async (move: { taskId: string }, guard: (task: Task) => boolean) => {
			const current = (await data.loadTasks({} as Project)).find((task) => task.id === move.taskId)!;
			return guard(current) ? moveTask(move) : current;
		}),
		runCleanupScript: vi.fn(),
		emitTaskSound: vi.fn(),
		pushAgentClosedTask: vi.fn(),
		getPushMessage: vi.fn(() => null),
		triggerColumnAgentIfNeeded: vi.fn(),
		notifyWatchedTaskStatusChange: vi.fn(),
	};
});

vi.mock("../logger", () => ({
	createLogger: () => ({
		debug: vi.fn(),
		info: vi.fn(),
		warn: vi.fn(),
		error: vi.fn(),
	}),
}));

vi.mock("../paths", () => ({
	DEV3_HOME: "/tmp/test-dev3",
}));

vi.mock("../socket-backpressure", () => ({
	flushAndEnd: vi.fn(),
	drainSocket: vi.fn(),
	pendingWrites: new Map(),
}));

vi.mock("../settings", () => ({
	loadSettings: vi.fn(() => ({ updateChannel: "stable", taskSortOrder: "oldest-first" })),
	saveSettings: vi.fn(),
	recordFavoriteUsages: vi.fn(),
}));

vi.mock("node:fs", () => ({
	existsSync: vi.fn(() => false),
	readdirSync: vi.fn(() => []),
	unlinkSync: vi.fn(),
	mkdirSync: vi.fn(),
	renameSync: vi.fn(),
	rmSync: vi.fn(),
	// Consumed by the tmux module (config writes + shim sanitation) pulled in
	// through rpc-handlers/tmux-pty.
	writeFileSync: vi.fn(),
	lstatSync: vi.fn(() => { throw new Error("ENOENT"); }),
	statSync: vi.fn(() => ({ isFile: () => true, size: 1 })),
	readlinkSync: vi.fn(() => { throw new Error("EINVAL"); }),
	realpathSync: vi.fn((p: string) => p),
	symlinkSync: vi.fn(),
	accessSync: vi.fn(),
}));

vi.mock("../scheduled-message-scheduler", async (original) => ({
	...(await original<typeof import("../scheduled-message-scheduler")>()),
	sendMessageImmediately: vi.fn(async () => ({ status: "delivered", spilledPath: null, messageId: "m" })),
}));

// The decline is judged against the task's merge; the judgement itself is tested in rpc-handlers.test.ts.
vi.mock("../lifecycle/activities", () => ({
	settleDeclinedCompletionMerge: vi.fn(async () => "not-merged"),
}));

import * as data from "../data";
import { moveTask, getPushMessage, pushAgentClosedTask } from "../rpc-handlers";
import { listPendingAgentRequests, resolveAgentRequest, withdrawCompletionRequest, _resetAgentRequestsForTests } from "../agent-requests";
import { resumeAwaitedApprovals } from "../cli-socket/approval-answers";
import { dev3AgentProofEnv } from "../harness-sender";
import { sendMessageImmediately } from "../scheduled-message-scheduler";

const { handleRequest } = await import("../cli-socket-server");

// ---- Helpers ----

function makeProject(overrides?: Partial<Project>): Project {
	return {
		id: "proj-1",
		name: "Test Project",
		path: "/tmp/test-project",
		setupScript: "",
		devScript: "",
		cleanupScript: "",
		defaultBaseBranch: "main",
		createdAt: new Date().toISOString(),
		...overrides,
	};
}

function makeTask(overrides?: Partial<Task>): Task {
	return {
		id: "task-abc12345-1111-2222-3333-444444444444",
		seq: 1,
		projectId: "proj-1",
		title: "Test task",
		description: "A test task",
		status: "in-progress",
		baseBranch: "main",
		worktreePath: "/tmp/wt",
		branchName: "dev3/task-test",
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		// Nobody waits for its answer, so its own agent may ask: see completion-request-gate.test.ts.
		origin: { kind: "automation" },
		...overrides,
	};
}

function makeRequest(params: Record<string, unknown>): CliRequest {
	return { id: "req-1", method: "task.requestCompletion", params };
}

function setupTask(task: Task): void {
	vi.mocked(data.getProject).mockResolvedValue(makeProject());
	vi.mocked(data.loadTasks).mockResolvedValue([task]);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.mocked(existsSync).mockImplementation(() => false);
	_resetAgentRequestsForTests();
});

describe("task.requestCompletion", () => {
	it("pushes agentCompletionRequested and completes the task on approval", async () => {
		const task = makeTask({ overview: "Agent overview", userOverview: "User overview wins" });
		setupTask(task);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		const completedTask = { ...task, status: "completed" as const };
		vi.mocked(moveTask).mockResolvedValue(completedTask);

		const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());

		const [event, payload] = pushFn.mock.calls[0] as [
			string,
			{ requestId: string; taskId: string; projectId: string; taskTitle: string; subject: TaskDialogSubject },
		];
		expect(event).toBe("agentCompletionRequested");
		expect(payload.taskId).toBe(task.id);
		expect(payload.projectId).toBe("proj-1");
		expect(payload.taskTitle).toBe("Test task");
		// The read-only dialog subject carries the effective overview (user override
		// wins over the agent one) plus project/seq/priority/label context.
		expect(payload.subject.overview).toBe("User overview wins");
		expect(payload.subject.projectName).toBe("Test Project");
		expect(payload.subject.seqLabel).toBe("1");
		expect(payload.subject.priority).toBe("P3");
		expect(payload.subject.labels).toEqual([]);

		resolveAgentRequest(payload.requestId, { approved: true });

		const resp = await respPromise;
		expect(resp.ok).toBe(true);
		expect(resp.data).toEqual({ approved: true, task: completedTask });
		expect(moveTask).toHaveBeenCalledWith({ taskId: task.id, projectId: "proj-1", newStatus: "completed", approvedAttachedRepo: null });
		// The user just answered the dialog: no "closed without asking" toast.
		expect(pushAgentClosedTask).not.toHaveBeenCalled();
	});

	// A retry joins ONE request but must still re-push it: a client that missed
	// the first push (starting up, transport dropped) is otherwise unreachable
	// from the CLI — see h0x91b/dev-3.0#1669 and the cancellation test.
	it("re-pushes the same request on a joined retry, without creating a second one", async () => {
		setupTask(makeTask());
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const first = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(1));
		const second = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", reason: "Another reason" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(2));

		const payload = pushFn.mock.calls[0][1] as { requestId: string };
		const retryPayload = pushFn.mock.calls[1][1] as { requestId: string };
		// The text the answer is bound to, not the retry's own.
		expect(retryPayload).toEqual(payload);
		resolveAgentRequest(payload.requestId, { approved: false });

		const [respA, respB] = await Promise.all([first, second]);
		expect(respA.data).toEqual({ approved: false });
		expect(respB.data).toEqual({ approved: false });
	});
});

describe("task.requestCompletion from a dev3 Agent chat", () => {
	let current: Task;
	const push = vi.fn();
	const told = () => vi.mocked(sendMessageImmediately).mock.calls.map(([, text]) => text);
	const ask = (over: Record<string, unknown> = {}) => handleRequest(makeRequest({
		taskId: current.id, projectId: "proj-1", sourceTaskId: current.id, detach: true, sourceDev3Proof: dev3AgentProofEnv(current.id).DEV3_AGENT_PROOF, ...over,
	}));

	beforeEach(() => {
		current = makeTask({ agentId: "builtin-dev3", status: "review-by-user" });
		setupTask(current);
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.getTask).mockImplementation(async () => current);
		vi.mocked(data.updateTaskWith).mockImplementation(async (_project, _id, change) => {
			const { updates, result } = change(current);
			current = { ...current, ...updates };
			return { task: current, result };
		});
		vi.mocked(getPushMessage).mockReturnValue(push);
	});

	it("returns at once, joins a repeated ask, and tells the chat a decline or a withdrawal exactly once", async () => {
		expect((await ask()).data).toEqual({ pending: true });
		expect((await ask()).data).toEqual({ pending: true });
		expect(told()).toEqual([]);
		resolveAgentRequest(listPendingAgentRequests("complete")[0].requestId, { approved: false });
		await vi.waitFor(() => expect(told()).toEqual([expect.stringContaining("declined to complete this task")]));
		await vi.waitFor(() => expect(current.awaitedApprovals).toBeNull());

		await ask();
		withdrawCompletionRequest(current.id);
		await vi.waitFor(() => expect(told()).toHaveLength(2));
		expect(told()[1]).toContain("was withdrawn");
		expect(moveTask).not.toHaveBeenCalled();
	});

	it("carries out an approval nobody waits for, and sends the ended chat nothing", async () => {
		vi.mocked(moveTask).mockImplementation(async () => (current = { ...current, status: "completed" }));
		await ask();
		resolveAgentRequest(listPendingAgentRequests("complete")[0].requestId, { approved: true });
		await vi.waitFor(() => expect(moveTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: current.id, newStatus: "completed" })));
		await new Promise((resolve) => setTimeout(resolve, 20));
		expect(told()).toEqual([]);
	});

	it("keeps an unproven caller waiting on its connection", async () => {
		const answer = ask({ sourceDev3Proof: "0".repeat(64) });
		await vi.waitFor(() => expect(listPendingAgentRequests("complete")).toHaveLength(1));
		resolveAgentRequest(listPendingAgentRequests("complete")[0].requestId, { approved: false });
		expect((await answer).data).toEqual({ approved: false });
		expect(told()).toEqual([]);
	});

	it("says after a restart that the request is gone, and says it once", async () => {
		await ask();
		// Nothing came back from disk: the new process holds no request.
		_resetAgentRequestsForTests();
		current = { ...current, awaitedApprovals: current.awaitedApprovals!.map((each) => ({ ...each, pid: 999_999_999 })) };
		await resumeAwaitedApprovals(makeProject(), current);
		await resumeAwaitedApprovals(makeProject(), current);
		expect(told()).toEqual([expect.stringContaining("the request is gone")]);
	});
});

describe("task.requestCompletion with --force", () => {
	it("completes an opted-in task at once, with no dialog and no connected window", async () => {
		const task = makeTask({ selfCompletion: true });
		setupTask(task);
		vi.mocked(getPushMessage).mockReturnValue(null);
		const completedTask = { ...task, status: "completed" as const };
		vi.mocked(moveTask).mockResolvedValue(completedTask);

		const resp = await handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", force: true }));

		expect(resp.ok).toBe(true);
		expect(resp.data).toEqual({ approved: true, task: completedTask });
		expect(moveTask).toHaveBeenCalledWith({ taskId: task.id, projectId: "proj-1", newStatus: "completed" });
		expect(listPendingAgentRequests("complete")).toHaveLength(0);
	});

	it("refuses a task that never opted in, and moves nothing", async () => {
		setupTask(makeTask());
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const resp = await handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", force: true }));

		expect(resp.ok).toBe(false);
		expect(resp.error).toContain("has not opted in to self-completion");
		// The refusal must not teach the agent how to grant itself the opt-in.
		expect(resp.error).not.toContain("--self-completion on");
		expect(resp.error).not.toContain("from outside");
		expect(moveTask).not.toHaveBeenCalled();
		expect(pushFn).not.toHaveBeenCalled();
	});
});

