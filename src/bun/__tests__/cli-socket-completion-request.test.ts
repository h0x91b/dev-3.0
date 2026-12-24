import { describe, it, expect, vi, beforeEach } from "vitest";
import { CLI_FAILURE_WORKTREE_HALF_REMOVED, isStatusGuardBlocked, type Project, type Task, type CliRequest, type TaskDialogSubject } from "../../shared/types";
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
	return {
		isActive: vi.fn((status: string) => ACTIVE.includes(status)),
		activateTask: vi.fn(),
		moveTask: vi.fn(),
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
	// Consumed by the tmux module (config writes + shim sanitation) pulled in
	// through rpc-handlers/tmux-pty.
	writeFileSync: vi.fn(),
	lstatSync: vi.fn(() => { throw new Error("ENOENT"); }),
	statSync: vi.fn(() => ({ isFile: () => true })),
	readlinkSync: vi.fn(() => { throw new Error("EINVAL"); }),
	realpathSync: vi.fn((p: string) => p),
	symlinkSync: vi.fn(),
	accessSync: vi.fn(),
}));

// The decline is judged against the task's merge; the judgement itself is tested in rpc-handlers.test.ts.
vi.mock("../lifecycle/activities", () => ({
	settleDeclinedCompletionMerge: vi.fn(async () => "not-merged"),
}));

import * as data from "../data";
import { settleDeclinedCompletionMerge } from "../lifecycle/activities";
import { moveTask, getPushMessage, pushAgentClosedTask } from "../rpc-handlers";
import { listPendingAgentRequests, resolveAgentRequest, voidAgentRequestsForTask, getAgentRequestState, _resetAgentRequestsForTests } from "../agent-requests";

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
	it("errors when the task is already completed (with or without --force), or when no app window is connected", async () => {
		setupTask(makeTask({ selfCompletion: true, status: "completed" }));

		for (const force of [false, true]) {
			const resp = await handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", force }));
			expect(resp.ok, `force=${force}`).toBe(false);
			expect(resp.error, `force=${force}`).toContain("already completed");
		}
		expect(moveTask).not.toHaveBeenCalled();

		setupTask(makeTask());
		vi.mocked(getPushMessage).mockReturnValue(null);

		const resp = await handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		expect(resp.ok).toBe(false);
		expect(resp.error).toContain("No app window is connected");
	});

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

	it("hands an approved bulk row's batch id to the move, so the whole batch chimes once", async () => {
		const task = makeTask();
		setupTask(task);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		vi.mocked(moveTask).mockResolvedValue({ ...task, status: "completed" });
		const batch = { id: "batch-12345678", size: 3, index: 1 };

		const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", batch }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());
		const [, payload] = pushFn.mock.calls[0] as [string, { requestId: string }];
		resolveAgentRequest(payload.requestId, { approved: true });

		expect((await respPromise).ok).toBe(true);
		expect(moveTask).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "completed", soundBatchId: "batch-12345678" }));
	});

	it("approves exactly the repo the dialog reports it checked, not what the task had when the request opened", async () => {
		const task = makeTask({ worktreePath: "/ops/s/ab/work", attachedRepo: "/ops/s/ab/work/wt-a" });
		setupTask(task);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		vi.mocked(moveTask).mockResolvedValue({ ...task, status: "completed" as const });

		const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());
		const [, payload] = pushFn.mock.calls[0] as [string, { requestId: string; subject: TaskDialogSubject }];
		expect(payload.subject).toMatchObject({ attachedRepoInFolder: true, attachedRepo: "/ops/s/ab/work/wt-a" });
		resolveAgentRequest(payload.requestId, { approved: true, attachedRepo: "/ops/s/ab/work/wt-a" });
		await respPromise;

		expect(moveTask).toHaveBeenCalledWith(expect.objectContaining({ newStatus: "completed", approvedAttachedRepo: "/ops/s/ab/work/wt-a" }));

		// No repo in the answer (its check failed, or the answer predates the field) approves none.
		const again = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(2));
		resolveAgentRequest((pushFn.mock.calls[1] as [string, { requestId: string }])[1].requestId, { approved: true });
		await again;
		expect(moveTask).toHaveBeenLastCalledWith(expect.objectContaining({ approvedAttachedRepo: null }));
	});

	it("flags an approved completion whose teardown left the worktree half removed (h0x91b/dev-3.0#2269)", async () => {
		const task = makeTask();
		setupTask(task);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		vi.mocked(moveTask).mockRejectedValue(new Error("Failed to remove worktree at /tmp/wt: error: failed to delete '/tmp/wt': Directory not empty"));
		vi.mocked(existsSync).mockImplementation((path) => path === "/tmp/wt");

		const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());
		resolveAgentRequest((pushFn.mock.calls[0][1] as { requestId: string }).requestId, { approved: true });

		const resp = await respPromise;
		expect(resp.ok).toBe(false);
		expect(resp.reason).toBe(CLI_FAILURE_WORKTREE_HALF_REMOVED);
		expect(resp.error).toContain("/tmp/wt is half removed");
		expect(resp.error).toContain('rm -rf "/tmp/wt"');

		// A teardown failure passes through untouched while the worktree is intact.
		vi.mocked(moveTask).mockRejectedValue(new Error("Failed to remove worktree at /tmp/wt: locked"));
		vi.mocked(existsSync).mockImplementation((path) => path === "/tmp/wt" || path === "/tmp/wt/.git");
		const intactPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(2));
		resolveAgentRequest((pushFn.mock.calls[1][1] as { requestId: string }).requestId, { approved: true });
		const intact = await intactPromise;
		expect(intact).toMatchObject({ ok: false, error: "Failed to remove worktree at /tmp/wt: locked" });
		expect(intact.reason).toBeUndefined();
	});

	it("shows another task's --reason attributed to it, and keeps it for a replayed dialog", async () => {
		const task = makeTask();
		const coordinator = makeTask({ id: "coord-0000-1111-2222-3333-444444444444", seq: 7, title: "Coordinate the board" });
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue([task, coordinator]);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const respPromise = handleRequest(makeRequest({
			taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: coordinator.id,
			reason: "  Its PR merged\u0007 an hour ago.\r\n\n\n\nNothing left to do.  ",
		}));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());

		const expected = { text: "Its PR merged an hour ago.\n\nNothing left to do.", from: { seq: 7, title: "Coordinate the board" } };
		const payload = pushFn.mock.calls[0][1] as { requestId: string; reason?: unknown };
		expect(payload.reason).toEqual(expected);
		expect(listPendingAgentRequests("complete")[0].dialog.reason).toEqual(expected);

		resolveAgentRequest(payload.requestId, { approved: false });
		await respPromise;
	});

	it("names another task that asks even without --reason, and marks a To Do target that has nothing to delete", async () => {
		const task = makeTask({ status: "todo", worktreePath: null });
		const coordinator = makeTask({ id: "coord-0000-1111-2222-3333-444444444444", seq: 7, title: "Coordinate the board" });
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue([task, coordinator]);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: coordinator.id }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());
		const payload = pushFn.mock.calls[0][1] as { requestId: string; requester?: { seq: number }; noTaskView?: boolean; nothingToDestroy?: boolean };
		expect(payload).not.toHaveProperty("reason");
		expect(payload.requester).toMatchObject({ seq: 7, title: "Coordinate the board", projectId: "proj-1", projectName: "Test Project", sameBoard: true });
		// Completion says "not running" through noTaskView alone.
		expect(payload.noTaskView).toBe(true);
		expect(payload).not.toHaveProperty("notRunning");
		expect(payload.nothingToDestroy).toBe(true);
		const replay = listPendingAgentRequests("complete")[0].dialog;
		expect(replay.requester).toMatchObject({ seq: 7, projectName: "Test Project", sameBoard: true });
		expect(replay.nothingToDestroy).toBe(true);

		resolveAgentRequest(payload.requestId, { approved: false });
		await respPromise;
	});

	it("names an asking variant by its seq and variant index", async () => {
		const task = makeTask();
		const variant = makeTask({ id: "vrnt-0000-1111-2222-3333-444444444444", seq: 7, variantIndex: 2, title: "Attempt two" });
		const sibling = makeTask({ id: "vrnt-1111-1111-2222-3333-444444444444", seq: 7, variantIndex: 1, title: "Attempt one" });
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue([task, variant, sibling]);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: variant.id }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());
		const payload = pushFn.mock.calls[0][1] as { requestId: string; requester?: Record<string, unknown> };
		expect(payload.requester).toMatchObject({ seq: 7, variantIndex: 2 });
		resolveAgentRequest(payload.requestId, { approved: false });
		await respPromise;
	});

	it("names a lone variant by its seq alone, as its card does", async () => {
		const task = makeTask();
		const lone = makeTask({ id: "vrnt-0000-1111-2222-3333-444444444444", seq: 7, variantIndex: 1, title: "Only attempt" });
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue([task, lone]);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: lone.id }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());
		const payload = pushFn.mock.calls[0][1] as { requestId: string; requester?: Record<string, unknown> };
		expect(payload.requester).toMatchObject({ seq: 7 });
		expect(payload.requester).not.toHaveProperty("variantIndex");
		resolveAgentRequest(payload.requestId, { approved: false });
		await respPromise;
	});

	it("names the other board when the asking task lives there", async () => {
		const task = makeTask();
		const other = makeTask({ id: "othr-0000-1111-2222-3333-444444444444", seq: 3, title: "Groom", projectId: "proj-2" });
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject(), makeProject({ id: "proj-2", name: "Website" })]);
		vi.mocked(data.getProject).mockImplementation(async (id: string) => makeProject(id === "proj-2" ? { id, name: "Website" } : {}));
		vi.mocked(data.loadTasks).mockImplementation(async (p: Project) => (p.id === "proj-2" ? [other] : [task]));
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: other.id }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());
		const payload = pushFn.mock.calls[0][1] as { requestId: string; requester?: Record<string, unknown> };
		expect(payload.requester).toMatchObject({ seq: 3, projectId: "proj-2", projectName: "Website" });
		expect(payload.requester).not.toHaveProperty("sameBoard");
		resolveAgentRequest(payload.requestId, { approved: false });
		await respPromise;
	});

	it("names no requester for the task's own agent, and never claims a running task deletes nothing", async () => {
		setupTask(makeTask());
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const own = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: makeTask().id }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(1));
		const payload = pushFn.mock.calls[0][1] as { requestId: string };
		expect(payload).not.toHaveProperty("requester");
		expect(payload).not.toHaveProperty("notRunning");
		expect(payload).not.toHaveProperty("nothingToDestroy");
		resolveAgentRequest(payload.requestId, { approved: false });
		await own;
	});

	it("shows the target's own --reason without naming a requester, and no reason when none was given", async () => {
		setupTask(makeTask());
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const own = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: makeTask().id, reason: "Merged." }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(1));
		const first = pushFn.mock.calls[0][1] as { requestId: string; reason?: unknown };
		expect(first.reason).toEqual({ text: "Merged." });
		resolveAgentRequest(first.requestId, { approved: false });
		await own;

		const bare = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(2));
		const second = pushFn.mock.calls[1][1] as { requestId: string };
		expect(second).not.toHaveProperty("reason");
		resolveAgentRequest(second.requestId, { approved: false });
		await bare;
	});

	it("marks the ask for a To Do task, which has no terminal view, and keeps the mark for a replay", async () => {
		setupTask(makeTask({ status: "todo" }));
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const todo = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(1));
		const first = pushFn.mock.calls[0][1] as { requestId: string; noTaskView?: boolean };
		expect(first.noTaskView).toBe(true);
		expect(listPendingAgentRequests("complete")[0].dialog.noTaskView).toBe(true);
		resolveAgentRequest(first.requestId, { approved: false });
		await todo;

		setupTask(makeTask());
		const running = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(2));
		const second = pushFn.mock.calls[1][1] as { requestId: string };
		expect(second).not.toHaveProperty("noTaskView");
		resolveAgentRequest(second.requestId, { approved: false });
		await running;
	});

	// The agent is blocked on the user's answer, so the task reads Has Questions
	// while it waits and goes back to work when the user says no.
	it("parks a working task in Has Questions while the agent waits and restores it on decline", async () => {
		const task = makeTask();
		setupTask(task);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		vi.mocked(moveTask).mockImplementation(async (p) => ({ ...task, status: p.newStatus ?? task.status }));

		const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: task.id }));
		await vi.waitFor(() => expect(moveTask).toHaveBeenCalledWith({
			taskId: task.id, projectId: "proj-1", newStatus: "user-questions", ifStatus: "in-progress", skipQuestionsBadge: true,
		}));

		const payload = pushFn.mock.calls[0][1] as { requestId: string };
		resolveAgentRequest(payload.requestId, { approved: false });

		expect((await respPromise).data).toEqual({ approved: false });
		expect(moveTask).toHaveBeenLastCalledWith({
			taskId: task.id, projectId: "proj-1", newStatus: "in-progress", ifStatus: "user-questions",
		});
	});

	it("moves nothing when a peer agent asks, or when the asking task is not working; declined answers approved:false", async () => {
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		const cases: Array<[string, Task, string]> = [
			["peer asks", makeTask(), "task-peer"],
			["task not working", makeTask({ status: "review-by-user" }), makeTask().id],
		];
		for (const [label, task, sourceTaskId] of cases) {
			setupTask(task);
			pushFn.mockClear();
			const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId }));
			await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());
			resolveAgentRequest((pushFn.mock.calls[0][1] as { requestId: string }).requestId, { approved: false });
			const resp = await respPromise;
			expect(resp.ok, label).toBe(true);
			expect(resp.data, label).toEqual({ approved: false });
			expect(moveTask, label).not.toHaveBeenCalled();
		}
	});

	// The orphan: a renderer that reloads before answering takes the only copy of
	// the dialog with it. The request stays alive, so both routes back to a user
	// must work — the retry's own push, and the pending list a fresh renderer asks
	// for on connect (it gets no push of its own).
	it("keeps a request answerable after the renderer that owned its dialog reloaded", async () => {
		setupTask(makeTask());
		const rendererA = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(rendererA);

		const first = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(rendererA).toHaveBeenCalledTimes(1));

		// The tab reloads. The agent's retry reaches the NEW renderer directly.
		const rendererB = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(rendererB);
		const retry = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(rendererB).toHaveBeenCalledTimes(1));
		expect(rendererB.mock.calls[0][0]).toBe("agentCompletionRequested");

		// ...and asking finds the same single request, with everything needed to draw it.
		const pending = listPendingAgentRequests("complete");
		expect(pending).toHaveLength(1);
		expect(pending[0].dialog.taskTitle).toBe("Test task");
		expect(pending[0].dialog.subject.projectName).toBe("Test Project");

		// Answering the redrawn dialog releases BOTH blocked callers.
		resolveAgentRequest(pending[0].requestId, { approved: false });
		const [respA, respB] = await Promise.all([first, retry]);
		expect(respA.data).toEqual({ approved: false });
		expect(respB.data).toEqual({ approved: false });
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
		const second = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(2));

		const payload = pushFn.mock.calls[0][1] as { requestId: string };
		const retryPayload = pushFn.mock.calls[1][1] as { requestId: string };
		expect(retryPayload.requestId).toBe(payload.requestId);
		resolveAgentRequest(payload.requestId, { approved: false });

		const [respA, respB] = await Promise.all([first, second]);
		expect(respA.data).toEqual({ approved: false });
		expect(respB.data).toEqual({ approved: false });
	});
});

// The reported bug: the dialog stayed open (or opened) after the task was
// already completed by another path — the board, or a merged PR — so the user
// had to answer a second time for a task that was already done.
describe("task.requestCompletion and the merge offer it absorbs", () => {
	async function ask(task = makeTask({ status: "review-by-user" })) {
		setupTask(task);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		vi.mocked(moveTask).mockResolvedValue({ ...task, status: "completed" });
		const respPromise = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());
		const { requestId } = pushFn.mock.calls[0][1] as { requestId: string };
		return { task, requestId, respPromise, pushFn };
	}

	it("judges the declined task's merge in the background, at the time of the decline, without holding the CLI", async () => {
		vi.mocked(settleDeclinedCompletionMerge).mockReturnValueOnce(new Promise(() => {}));
		const { task, requestId, respPromise } = await ask();
		const before = Date.now();
		resolveAgentRequest(requestId, { approved: false });
		expect((await respPromise).data).toEqual({ approved: false });
		await vi.waitFor(() => expect(settleDeclinedCompletionMerge).toHaveBeenCalledTimes(1));
		const [projectId, taskId, judgedRequestId, declinedAt] = vi.mocked(settleDeclinedCompletionMerge).mock.calls[0]!;
		expect([projectId, taskId, judgedRequestId]).toEqual(["proj-1", task.id, requestId]);
		expect(declinedAt).toBeGreaterThanOrEqual(before);
		expect(declinedAt).toBeLessThanOrEqual(Date.now());
	});

	it("judges one decline once, however many callers waited on it", async () => {
		const { requestId, respPromise, pushFn } = await ask();
		const retry = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(2));
		resolveAgentRequest(requestId, { approved: false });
		await Promise.all([respPromise, retry]);
		await vi.waitFor(() => expect(settleDeclinedCompletionMerge).toHaveBeenCalled());
		await new Promise((r) => setTimeout(r, 10));
		expect(settleDeclinedCompletionMerge).toHaveBeenCalledTimes(1);
	});

	it("judges nothing on approval or when nobody answered", async () => {
		for (const decision of [{ approved: true }, { approved: false, stale: true }]) {
			const { requestId, respPromise } = await ask();
			resolveAgentRequest(requestId, decision);
			await respPromise;
		}
		await new Promise((r) => setTimeout(r, 10));
		expect(settleDeclinedCompletionMerge).not.toHaveBeenCalled();
	});

	it("still answers the CLI when the judgement fails", async () => {
		vi.mocked(settleDeclinedCompletionMerge).mockRejectedValueOnce(new Error("disk full"));
		const { requestId, respPromise } = await ask();
		resolveAgentRequest(requestId, { approved: false });
		const resp = await respPromise;
		expect(resp.ok).toBe(true);
		expect(resp.data).toEqual({ approved: false });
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

	it("hands a bulk --force row's sound batch to the move, so the whole call chimes once", async () => {
		const task = makeTask({ selfCompletion: true });
		setupTask(task);
		vi.mocked(moveTask).mockResolvedValue({ ...task, status: "completed" });

		await handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", force: true, soundBatchId: "sound-12345678" }));

		expect(moveTask).toHaveBeenCalledWith({ taskId: task.id, projectId: "proj-1", newStatus: "completed", soundBatchId: "sound-12345678" });
	});

	it("announces the completion with its own agent as the closer, since no dialog told the user", async () => {
		const task = makeTask({ selfCompletion: true, seq: 7, title: "Ship it" });
		setupTask(task);
		vi.mocked(moveTask).mockResolvedValue({ ...task, status: "completed" });

		await handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", force: true, sourceTaskId: task.id }));

		expect(pushAgentClosedTask).toHaveBeenCalledWith({
			taskId: task.id, projectId: "proj-1", seq: 7, title: "Ship it", status: "completed", by: { kind: "self" },
		});
	});

	it("names the task that completed it when its creator or a coordinator used --force", async () => {
		const task = makeTask({ selfCompletion: true, seq: 7, title: "Ship it" });
		const creator = makeTask({ id: "task-coord000-1111-2222-3333-444444444444", seq: 3, title: "Coordinate the board", status: "in-progress" });
		vi.mocked(data.loadProjects).mockResolvedValue([makeProject()]);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		vi.mocked(data.loadTasks).mockResolvedValue([task, creator]);
		vi.mocked(moveTask).mockResolvedValue({ ...task, status: "completed" });

		await handleRequest(makeRequest({ taskId: task.id, projectId: "proj-1", force: true, sourceTaskId: creator.id }));

		expect(pushAgentClosedTask).toHaveBeenCalledWith(expect.objectContaining({
			taskId: task.id,
			status: "completed",
			by: { kind: "task", taskId: creator.id, projectId: "proj-1", seq: 3, title: "Coordinate the board" },
		}));
	});

	it("says the command line closed it when no task context came with the --force", async () => {
		const task = makeTask({ selfCompletion: true });
		setupTask(task);
		vi.mocked(moveTask).mockResolvedValue({ ...task, status: "completed" });

		await handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", force: true }));

		expect(pushAgentClosedTask).toHaveBeenCalledWith(expect.objectContaining({ by: { kind: "outside" } }));
	});

	it("announces nothing when the move did not end the task", async () => {
		const task = makeTask({ selfCompletion: true });
		setupTask(task);
		vi.mocked(moveTask).mockRejectedValue(new Error("teardown failed"));

		const resp = await handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", force: true, sourceTaskId: task.id }));

		expect(resp.ok).toBe(false);
		expect(pushAgentClosedTask).not.toHaveBeenCalled();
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

describe("task.move straight to a terminal status (no CLI approval detour)", () => {
	it("announces a raw socket move into Completed, and stays quiet for an ordinary move", async () => {
		const task = makeTask({ status: "review-by-user" });
		setupTask(task);
		vi.mocked(moveTask).mockResolvedValueOnce({ ...task, status: "completed" });

		await handleRequest({ id: "req-raw", method: "task.move", params: { taskId: task.id, projectId: "proj-1", newStatus: "completed", sourceTaskId: task.id } });
		expect(pushAgentClosedTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: task.id, status: "completed", by: { kind: "self" } }));

		vi.mocked(pushAgentClosedTask).mockClear();
		vi.mocked(moveTask).mockResolvedValueOnce({ ...task, status: "in-progress" });
		await handleRequest({ id: "req-plain", method: "task.move", params: { taskId: task.id, projectId: "proj-1", newStatus: "in-progress", sourceTaskId: task.id } });
		expect(pushAgentClosedTask).not.toHaveBeenCalled();
	});
});

describe("task.requestCompletion when the task ends by another path", () => {
	const TASK_ID = "task-abc12345-1111-2222-3333-444444444444";

	it("closes the open dialog and answers the CLI as soon as the task completes or is deleted elsewhere", async () => {
		setupTask(makeTask());
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);

		const resp = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledWith("agentCompletionRequested", expect.anything()));
		const { requestId } = pushFn.mock.calls[0][1] as { requestId: string };

		// The board/PR-merge move lands: the lifecycle persists the terminal status and voids.
		vi.mocked(data.loadTasks).mockResolvedValue([makeTask({ status: "completed" })]);
		voidAgentRequestsForTask(TASK_ID);

		// The resolve broadcasts `agentRequestResolved` (agent-requests.test.ts), which closes every client's copy.
		expect(getAgentRequestState("complete", TASK_ID)).toMatchObject({ state: "answered", requestId, stale: true });
		expect((await resp).data).toEqual({ approved: false, stale: true, taskStatus: "completed" });
		expect(listPendingAgentRequests("complete")).toEqual([]);
		expect(moveTask).not.toHaveBeenCalled();

		// A task deleted while the dialog was open answers with a null status.
		setupTask(makeTask());
		pushFn.mockClear();
		const deleted = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledWith("agentCompletionRequested", expect.anything()));
		vi.mocked(data.loadTasks).mockResolvedValue([]);
		voidAgentRequestsForTask(TASK_ID);
		expect((await deleted).data).toEqual({ approved: false, stale: true, taskStatus: null });
	});

	it("never pushes a dialog when the task completed between the read and the registration", async () => {
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		vi.mocked(data.getProject).mockResolvedValue(makeProject());
		// First read (resolving the task) sees it running; the re-read after the
		// request is registered sees the completion that raced it.
		vi.mocked(data.loadTasks)
			.mockResolvedValueOnce([makeTask()])
			.mockResolvedValue([makeTask({ status: "completed" })]);

		const resp = await handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));

		expect(resp.data).toEqual({ approved: false, stale: true, taskStatus: "completed" });
		expect(pushFn.mock.calls.map(([event]) => event)).not.toContain("agentCompletionRequested");
		expect(listPendingAgentRequests("complete")).toEqual([]);
	});


	it("still lets the user's own approval complete the task — voiding after it is a no-op", async () => {
		const task = makeTask();
		setupTask(task);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		const completed = { ...task, status: "completed" as const };
		// The approved move runs the lifecycle, which voids every request for the task.
		vi.mocked(moveTask).mockImplementation(async (p) => {
			if (p.newStatus !== "completed") return { ...task, status: p.newStatus ?? task.status };
			voidAgentRequestsForTask(TASK_ID);
			return completed;
		});

		const resp = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1" }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledWith("agentCompletionRequested", expect.anything()));
		const { requestId } = pushFn.mock.calls[0][1] as { requestId: string };
		resolveAgentRequest(requestId, { approved: true });

		expect((await resp).data).toEqual({ approved: true, task: completed });
	});
});

// The moves land on one stored task through the real status guard, the way the
// lifecycle's guarded write does, so a refused move really changes nothing.
describe("task.requestCompletion parking against the real status guards", () => {
	const TASK_ID = "task-abc12345-1111-2222-3333-444444444444";
	let stored: Task;

	function guardedBoard(task: Task, project: Partial<Project> = {}): void {
		stored = { ...task };
		vi.mocked(data.getProject).mockResolvedValue(makeProject(project));
		vi.mocked(data.loadTasks).mockImplementation(async () => [{ ...stored }]);
		vi.mocked(moveTask).mockImplementation(async (p) => {
			if (p.newStatus && !isStatusGuardBlocked(stored.status, p)) stored = { ...stored, status: p.newStatus };
			return { ...stored };
		});
	}

	async function ownAsk(params: Record<string, unknown> = {}) {
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		const connection = new AbortController();
		const resp = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: TASK_ID, ...params }), connection.signal);
		await vi.waitFor(() => expect(stored.status).toBe("user-questions"));
		const { requestId } = pushFn.mock.calls[0][1] as { requestId: string };
		return { resp, requestId, connection, pushFn };
	}

	function stopHook(stopTarget = "review-by-user") {
		return handleRequest({ id: "req-stop", method: "task.move", params: { taskId: TASK_ID, projectId: "proj-1", newStatus: stopTarget, ifStatus: "in-progress", sourceTaskId: TASK_ID } });
	}

	it("completes a parked task on approval", async () => {
		guardedBoard(makeTask());
		const { resp, requestId } = await ownAsk();

		resolveAgentRequest(requestId, { approved: true });

		expect((await resp).data).toMatchObject({ approved: true, task: { status: "completed" } });
		expect(stored.status).toBe("completed");
	});

	it("gives a task whose agent stopped waiting the move its refused Stop hook would have made", async () => {
		guardedBoard(makeTask());
		const { resp, requestId, connection } = await ownAsk();
		// The CLI dies, the turn ends, and the Stop hook's guarded move is refused.
		connection.abort();
		await stopHook();
		expect(stored.status).toBe("user-questions");

		resolveAgentRequest(requestId, { approved: false });

		expect((await resp).data).toEqual({ approved: false });
		expect(stored.status).toBe("review-by-user");
	});

	it("uses the project's AI review lane as that stop target when auto review is on", async () => {
		guardedBoard(makeTask(), { autoReviewEnabled: true });
		const { resp, requestId, connection } = await ownAsk();
		connection.abort();

		resolveAgentRequest(requestId, { approved: false });

		await resp;
		expect(stored.status).toBe("review-by-ai");
	});

	it("counts a re-attached CLI as still waiting after its first connection dropped", async () => {
		guardedBoard(makeTask());
		const { resp, requestId, connection, pushFn } = await ownAsk();
		connection.abort();
		const reattach = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: TASK_ID, attachOnly: true }), new AbortController().signal);
		// A joined re-attach pushes the dialog again.
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalledTimes(2));

		resolveAgentRequest(requestId, { approved: false });

		expect((await resp).data).toEqual({ approved: false });
		expect((await reattach).data).toEqual({ approved: false });
		expect(stored.status).toBe("in-progress");
	});

	it("leaves a task the agent already took back to work alone on decline", async () => {
		guardedBoard(makeTask());
		const { resp, requestId, connection } = await ownAsk();
		// A Bash timeout returns control to the agent; its next PreToolUse unparks the task.
		connection.abort();
		await handleRequest({ id: "req-hook", method: "task.move", params: { taskId: TASK_ID, projectId: "proj-1", newStatus: "in-progress", ifStatusNot: "review-by-ai", sourceTaskId: TASK_ID } });
		expect(stored.status).toBe("in-progress");

		resolveAgentRequest(requestId, { approved: false });

		await resp;
		expect(stored.status).toBe("in-progress");
	});

	it("never unparks a task the park move did not land in Has Questions", async () => {
		guardedBoard(makeTask());
		// Something else moved the task between the read and the park, so the guard refuses it.
		vi.mocked(moveTask).mockImplementationOnce(async () => {
			stored = { ...stored, status: "review-by-user" };
			return { ...stored };
		});
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		const resp = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", sourceTaskId: TASK_ID }), new AbortController().signal);
		await vi.waitFor(() => expect(moveTask).toHaveBeenCalledTimes(1));
		const { requestId } = pushFn.mock.calls[0][1] as { requestId: string };

		resolveAgentRequest(requestId, { approved: false });

		expect((await resp).data).toEqual({ approved: false });
		expect(moveTask).toHaveBeenCalledTimes(1);
		expect(stored.status).toBe("review-by-user");
	});
});
