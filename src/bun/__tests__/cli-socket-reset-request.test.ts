import { describe, it, expect, vi, beforeEach } from "vitest";
import { type Project, type Task, type CliRequest } from "../../shared/types";

// ---- Mocks (same boundary set as cli-socket-handlers.test.ts) ----

vi.mock("../data", () => ({
	loadProjects: vi.fn(),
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
		resetTaskToTodo: vi.fn(),
		runCleanupScript: vi.fn(),
		emitTaskSound: vi.fn(),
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

import * as data from "../data";
import { moveTask, resetTaskToTodo, getPushMessage } from "../rpc-handlers";
import { listPendingAgentRequests, resolveAgentRequest, _resetAgentRequestsForTests } from "../agent-requests";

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
		...overrides,
	};
}

function makeRequest(params: Record<string, unknown>): CliRequest {
	return { id: "req-1", method: "task.requestReset", params };
}

function setupTask(task: Task): void {
	vi.mocked(data.getProject).mockResolvedValue(makeProject());
	vi.mocked(data.loadTasks).mockResolvedValue([task]);
}

beforeEach(() => {
	vi.clearAllMocks();
	_resetAgentRequestsForTests();
});

const STARTED = "2026-09-25T10:00:00.000Z";

async function openRequest(task: Task, params: Record<string, unknown> = {}) {
	setupTask(task);
	const pushFn = vi.fn();
	vi.mocked(getPushMessage).mockReturnValue(pushFn);
	const resp = handleRequest(makeRequest({ taskId: "task-abc12345", projectId: "proj-1", ...params }));
	await vi.waitFor(() => expect(pushFn).toHaveBeenCalled());
	const [event, payload] = pushFn.mock.calls[0] as [string, { requestId: string }];
	return { resp, event, requestId: payload.requestId };
}

describe("task.requestReset (T17, T17b)", () => {
	it("pushes its OWN dialog channel even for an out-of-task caller, and resets with the consent captured when it opened", async () => {
		const task = makeTask({ status: "review-by-user", lifecycleStartedAt: STARTED });
		const { resp, event, requestId } = await openRequest(task);
		expect(event).toBe("agentResetRequested");
		expect(listPendingAgentRequests("cancel")).toHaveLength(0);
		expect(listPendingAgentRequests("reset")).toHaveLength(1);

		const reset = { ...task, status: "todo" as const, worktreePath: null };
		vi.mocked(resetTaskToTodo).mockResolvedValue({ task: reset, keptBranches: [] });
		resolveAgentRequest(requestId, { approved: true });

		expect((await resp).data).toEqual({ approved: true, task: reset, keptBranches: [] });
		expect(resetTaskToTodo).toHaveBeenCalledWith({
			taskId: task.id,
			projectId: "proj-1",
			consent: { worktreePath: "/tmp/wt", lifecycleStartedAt: STARTED, attachedRepo: null, approvedAttachedRepo: null },
		});
		expect(moveTask).not.toHaveBeenCalled();
	});
});

// S5 (Seq 2003 review 2003-010): every waiter joined to one reset request — a
// retry, a re-attach after a dropped socket — gets the SAME outcome of ONE reset.
describe("task.requestReset — joined waiters", () => {
	it("an answer from another dialog kind cannot settle a reset", async () => {
		const { resp, requestId } = await openRequest(makeTask());
		expect(resolveAgentRequest(requestId, { approved: true }, "cancel")).toBe(false);
		expect(listPendingAgentRequests("reset")).toHaveLength(1);
		resolveAgentRequest(requestId, { approved: false }, "reset");
		expect((await resp).data).toEqual({ approved: false });
	});
});
