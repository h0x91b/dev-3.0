import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Project, Task, CliRequest } from "../../shared/types";

// ---- Mocks (same boundary set as cli-socket-completion-request.test.ts) ----

vi.mock("../data", () => ({
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(() => []),
	getProject: vi.fn(),
	loadTasks: vi.fn(),
	getTask: vi.fn(),
	addTask: vi.fn(),
	updateTask: vi.fn(),
	updateProject: vi.fn(),
}));

const dev3Start = vi.hoisted(() => ({ block: null as string | null }));
vi.mock("../harness/accounts", async (original) => ({
	...await original<typeof import("../harness/accounts")>(),
	harnessComposerAccounts: () => ({ accounts: dev3Start.block ? [] : [{ id: "a", label: "A", email: null, signedIn: true, signIns: [] }], activeId: "a" }),
}));
vi.mock("../rpc-handlers/harness-conversation", () => ({
	harnessConversationHandlers: { listHarnessModels: vi.fn(async () => [{ provider: "mock", id: "x", name: "X", isDefault: true }]) },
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
		launchTaskWithAgentChoice: vi.fn(),
		createScratchTask: vi.fn(),
		deleteTask: vi.fn(),
		runCleanupScript: vi.fn(),
		emitTaskSound: vi.fn(),
		getPushMessage: vi.fn(() => null),
		triggerColumnAgentIfNeeded: vi.fn(),
		notifyWatchedTaskStatusChange: vi.fn(),
	};
});

vi.mock("../scheduled-message-author", () => ({
	AGENT_IDENTITY_UNSUPPORTED_DETAIL: "agent identity cannot be verified on Windows yet",
	captureScheduledMessageAuthor: vi.fn(async () => null),
	resolveScheduledMessageAuthorPane: vi.fn(),
	captureSenderAgent: vi.fn(async (_task: unknown, paneId: string | null) =>
		paneId
			? { ok: true, author: { paneId, sessionId: "conv-r", paneToken: "gen-1", agentProcess: "77@x" } }
			: { ok: false, reason: "no-agent", detail: "dev3 was not run from a task terminal pane, so there is no sending agent" }),
}));
vi.mock("../agent-launch-handoff", () => ({
	deliverLaunchHandoff: vi.fn(() => Promise.resolve(true)),
}));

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
	// Auto-approval off by default here: these cases assert the ask/answer
	// contract, and a live 5-minute timer would outlive the test process.
	loadSettings: vi.fn(() => ({ updateChannel: "stable", taskSortOrder: "oldest-first", agentLaunchAutoApproveMinutes: 0 })),
	saveSettings: vi.fn(),
	recordFavoriteUsages: vi.fn(),
}));

vi.mock("../external-senders", () => ({
	requireExternalSender: vi.fn((id: string) => {
		if (id !== "openclaw:home:main") throw new Error(`Unknown external sender "${id}".`);
		return { id, label: "OpenClaw main (home)" };
	}),
}));

vi.mock("../cli-agent-spawn", () => ({
	validateLaunchSuggestion: vi.fn(),
}));

vi.mock("../agents", async () => {
	const { DEFAULT_AGENTS } = await import("../../shared/types");
	return { getAllAgents: vi.fn().mockResolvedValue(DEFAULT_AGENTS) };
});
vi.mock("node:fs", () => ({
	existsSync: vi.fn(() => false),
	readdirSync: vi.fn(() => []),
	unlinkSync: vi.fn(),
	mkdirSync: vi.fn(),
	writeFileSync: vi.fn(),
	lstatSync: vi.fn(() => { throw new Error("ENOENT"); }),
	statSync: vi.fn(() => ({ isFile: () => true })),
	readlinkSync: vi.fn(() => { throw new Error("EINVAL"); }),
	realpathSync: vi.fn((p: string) => p),
	symlinkSync: vi.fn(),
	accessSync: vi.fn(),
}));

import * as data from "../data";
import { moveTask, launchTaskWithAgentChoice, getPushMessage } from "../rpc-handlers";
import { deliverLaunchHandoff } from "../agent-launch-handoff";
import { resolveAgentRequest, _resetAgentRequestsForTests } from "../agent-requests";
import { loadSettings } from "../settings";
import { getAllAgents } from "../agents";

const { handleRequest } = await import("../cli-socket-server");
const { requestAgentLaunchApproval } = await import("../cli-socket/approvals");

// ---- Helpers ----

const REQUESTER_ID = "task-req11111-1111-2222-3333-444444444444";
const TARGET_ID = "task-tgt22222-1111-2222-3333-444444444444";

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
		id: TARGET_ID,
		seq: 7,
		projectId: "proj-1",
		title: "Target task",
		description: "Waiting in To Do",
		status: "todo",
		baseBranch: "main",
		worktreePath: null,
		branchName: null,
		groupId: null,
		variantIndex: null,
		agentId: null,
		configId: null,
		createdAt: new Date().toISOString(),
		updatedAt: new Date().toISOString(),
		...overrides,
	};
}

const requester = makeTask({ id: REQUESTER_ID, seq: 3, title: "Asking task", status: "in-progress" });

function setupBoard(target: Task): void {
	const project = makeProject();
	vi.mocked(data.getProject).mockResolvedValue(project);
	vi.mocked(data.loadProjects).mockResolvedValue([project]);
	vi.mocked(data.loadTasks).mockResolvedValue([target, requester]);
}

function moveRequest(params: Record<string, unknown>): CliRequest {
	return { id: "req-1", method: "task.move", params };
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetAgentRequestsForTests();
	vi.mocked(deliverLaunchHandoff).mockResolvedValue(true);
	// The launch answers once the child's preparation settles; by default it started.
	vi.mocked(data.getTask).mockImplementation(async (_project, id) => makeTask({ id, status: "in-progress", runtimeState: { runtime: "running", updatedAt: 1 } }));
});

describe("task.move — agent-initiated launch approval", () => {
	it("asks the user, then launches with the picked agent and hands off to the child", async () => {
		const target = makeTask({ overview: "Fix the parser" });
		setupBoard(target);
		// The asker lives on its own board, so the mask assertion below cannot pass on the target's id.
		vi.mocked(data.loadTasks).mockResolvedValue([target, { ...requester, projectId: "proj-asker" }]);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		const launched = {
			...target,
			status: "in-progress" as const,
			preparing: true,
			runtimeState: { runtime: "preparing" as const, runId: "run-42", updatedAt: 1 },
		};
		vi.mocked(launchTaskWithAgentChoice).mockResolvedValue([launched]);

		const respPromise = handleRequest(moveRequest({
			taskId: TARGET_ID,
			newStatus: "in-progress",
			projectId: "proj-1",
			sourceTaskId: REQUESTER_ID,
		}));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());

		const [event, payload] = pushFn.mock.calls[0] as [string, Record<string, unknown>];
		expect(event).toBe("agentLaunchRequested");
		expect(payload.taskId).toBe(TARGET_ID);
		expect(payload.taskTitle).toBe("Target task");
		expect(payload.targetStatus).toBe("in-progress");
		expect(payload.scratch).toBe(false);
		// The dialog names who is asking, so the user is not guessing.
		expect(payload.requesterSeq).toBe(3);
		expect(payload.requesterTitle).toBe("Asking task");
		// Streamer mode masks the asker's text by its own board, and the dialog's #3 opens it there.
		expect(payload.requesterProjectId).toBe("proj-asker");
		expect(payload.requesterTaskId).toBe(REQUESTER_ID);
		// No stored effort: the dialog's effort row offers Default.
		expect(payload).not.toHaveProperty("taskThinkingLevel");

		const launch = { variants: [{ agentId: "builtin-claude", configId: "claude-auto", accountId: null }] };
		resolveAgentRequest(payload.requestId as string, { approved: true, launch });

		const resp = await respPromise;
		expect(resp.ok).toBe(true);
		expect(resp.data).toMatchObject({ approved: true, seq: 7, title: "Target task" });
		expect((resp.data as { launched: Array<{ replyCommand: string }> }).launched[0]!.replyCommand).toContain("dev3 message --task seq:7");
		// The user's pick reaches the launch — NOT the default agent.
		expect(launchTaskWithAgentChoice).toHaveBeenCalledWith({
			taskId: TARGET_ID,
			projectId: "proj-1",
			targetStatus: "in-progress",
			// P3 both sides: neither task set one, so nothing is inherited.
			choice: { ...launch, priority: "P3" },
			// Kept with the start, so a restart does not lose who asked.
			asker: { source: expect.objectContaining({ taskId: REQUESTER_ID }), handoff: true, note: null },
		});
		// A plain move would have ignored the picked agent entirely.
		expect(moveTask).not.toHaveBeenCalled();
		expect(deliverLaunchHandoff).toHaveBeenCalledWith(expect.objectContaining({
			childTaskId: TARGET_ID,
			source: expect.objectContaining({ seq: 3 }),
			// No --handoff-file: the child still gets dev3's own default note.
			launcherNote: null,
			// The run the launch started: a dev3 variant's note waits for that run's description.
			launchRunId: "run-42",
		}));
	});

	it("lists the pending launch in approvals.list, and a decline launches nothing and clears it", async () => {
		setupBoard(makeTask());
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		vi.mocked(launchTaskWithAgentChoice).mockResolvedValue([makeTask({ status: "in-progress" })]);

		const respPromise = handleRequest(moveRequest({ taskId: TARGET_ID, newStatus: "in-progress", projectId: "proj-1", sourceTaskId: REQUESTER_ID }));
		await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());

		const listed = await handleRequest({ id: "req-2", method: "approvals.list", params: {} });
		expect((listed.data as { requests: unknown[] }).requests).toEqual([expect.objectContaining({
			kind: "launch", taskId: TARGET_ID, taskTitle: "Target task", seqLabel: "7", projectName: "Test Project",
			requesterTaskId: REQUESTER_ID, requesterSeq: 3, requesterTitle: "Asking task", requesterSenderId: null,
		})]);

		resolveAgentRequest((pushFn.mock.calls[0]![1] as { requestId: string }).requestId, { approved: false });
		// Declining launches nothing.
		expect((await respPromise).data).toEqual({ approved: false });
		expect(launchTaskWithAgentChoice).not.toHaveBeenCalled();
		expect(deliverLaunchHandoff).not.toHaveBeenCalled();
		const after = await handleRequest({ id: "req-3", method: "approvals.list", params: {} });
		expect(after.data).toEqual({ requests: [] });
	});

	it("leaves out the Claude login of a Bedrock start, in the dialog and when nobody answers it", async () => {
		const target = makeTask();
		setupBoard(target);
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		vi.mocked(loadSettings).mockReturnValue({ agentLaunchAutoApproveMinutes: 1 } as never);
		vi.mocked(launchTaskWithAgentChoice).mockResolvedValue([{ ...target, status: "in-progress" as const }]);
		vi.mocked(getAllAgents).mockResolvedValueOnce([{ id: "bedrock", name: "Bedrock", baseCommand: "claude", llmProvider: "bedrock", configurations: [{ id: "auto", name: "Auto" }] }]);
		vi.useFakeTimers();
		const started = requestAgentLaunchApproval({
			project: makeProject(), task: target, targetStatus: "in-progress",
			requester: { taskId: REQUESTER_ID, seq: 3, projectId: "proj-1" } as never,
			suggested: { agentId: "bedrock", configId: "auto", accountId: "acct-1" },
		}).finally(() => vi.useRealTimers());
		await vi.advanceTimersByTimeAsync(60_000);
		await started;
		const shown = { agentId: "bedrock", configId: "auto" };
		expect(pushFn.mock.calls.find(([name]) => name === "agentLaunchRequested")![1].suggested).toEqual(shown);
		expect(launchTaskWithAgentChoice).toHaveBeenCalledWith(expect.objectContaining({ choice: { variants: [shown], priority: "P3" } }));
	});

	it("never lets an agent's suggestion loosen permissions on someone else's code past Settings or the task's own mode", async () => {
		const ASK = "dev3-ask-changes|model=mock/x";
		const NEVER = "dev3-never-ask|model=mock/x";
		vi.mocked(getPushMessage).mockReturnValue(null);
		const base = { updateChannel: "stable", taskSortOrder: "oldest-first", agentLaunchAutoApproveMinutes: 0 };
		const preset = (configId: string | null) => ({ ...base, ...(configId ? { defaultLaunchAgentId: "builtin-dev3", defaultLaunchConfigId: configId } : {}) });
		const launched = async (task: Partial<Task>, saved: string | null, configId = NEVER) => {
			const target = makeTask(task);
			setupBoard(target);
			vi.mocked(loadSettings).mockReturnValue(preset(saved) as never);
			vi.mocked(launchTaskWithAgentChoice).mockClear().mockResolvedValue([{ ...target, status: "in-progress" as const }]);
			await requestAgentLaunchApproval({
				project: makeProject(), task: target, targetStatus: "in-progress", preApproved: true,
				requester: { taskId: REQUESTER_ID, seq: 3, title: "Asking task", projectId: "proj-1" },
				suggested: { agentId: "builtin-dev3", configId },
			});
			return vi.mocked(launchTaskWithAgentChoice).mock.calls[0][0].choice.variants[0].configId;
		};
		try {
			expect(await launched({ foreignCode: true }, null)).toBe(NEVER);
			expect(await launched({ foreignCode: true }, "dev3-ask-changes")).toBe(ASK);
			expect(await launched({ foreignCode: true, agentId: "builtin-dev3", configId: "dev3-ask-changes" }, null)).toBe(ASK);
			// An old chat being reopened: Never ask is stored, Ask is what it ran in.
			const old = { foreignCode: true, status: "completed", agentId: "builtin-dev3", configId: "dev3-never-ask" } as const;
			expect(await launched(old, null)).toBe(ASK);
			expect(await launched({ ...old, foreignBypass: true }, "dev3-ask-changes")).toBe(NEVER);
			// Tightening is always allowed, and own code is not touched.
			expect(await launched({ foreignCode: true }, null, ASK)).toBe(ASK);
			expect(await launched({}, "dev3-ask-changes")).toBe(NEVER);
		} finally {
			vi.mocked(loadSettings).mockReturnValue(base as never);
		}
	});
});

describe("task.moveAsSender — a start an external sender asks for", () => {
	function senderMoveRequest(params: Record<string, unknown>): CliRequest {
		return { id: "req-1", method: "task.moveAsSender", params };
	}

	it("refuses moving a running task, so no column agent starts without a dialog, but a repeated start is a no-op", async () => {
		setupBoard(makeTask({ status: "in-progress" }));
		const pushFn = vi.fn();
		vi.mocked(getPushMessage).mockReturnValue(pushFn);
		const refused = await handleRequest(senderMoveRequest({ taskId: TARGET_ID, newStatus: "review-by-ai", projectId: "proj-1", asSender: "openclaw:home:main" }));
		expect(refused).toMatchObject({ ok: false, error: "A sender can only start a task that is not running." });
		const repeated = await handleRequest(senderMoveRequest({ taskId: TARGET_ID, newStatus: "in-progress", projectId: "proj-1", asSender: "openclaw:home:main" }));
		expect(repeated).toMatchObject({ ok: true, data: { id: TARGET_ID, status: "in-progress" } });
		expect(moveTask).not.toHaveBeenCalled();
		expect(pushFn).not.toHaveBeenCalled();
	});
});
