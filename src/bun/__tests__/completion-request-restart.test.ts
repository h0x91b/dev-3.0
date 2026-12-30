import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

const board = vi.hoisted(() => ({ project: null as unknown, tasks: new Map<string, unknown>() }));
const spies = vi.hoisted(() => ({ moveTask: vi.fn(), push: vi.fn(), told: vi.fn() }));

vi.mock("../data", () => ({
	getProject: vi.fn(async () => board.project),
	loadProjects: vi.fn(async () => [board.project]),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(async () => [...board.tasks.values()]),
	getTask: vi.fn(async (_project: unknown, id: string) => board.tasks.get(id)),
	findTaskStrict: vi.fn(async (_projectId: string, id: string) => {
		const task = board.tasks.get(id);
		return task ? { project: board.project, task } : null;
	}),
	updateTaskWith: vi.fn(async (_project: unknown, id: string, change: (task: Task) => { updates: Partial<Task>; result: unknown }) => {
		const current = board.tasks.get(id) as Task;
		const { updates, result } = change(current);
		const task = { ...current, ...updates };
		board.tasks.set(id, task);
		return { task, result };
	}),
	addTask: vi.fn(),
	updateTask: vi.fn(),
	updateProject: vi.fn(),
}));
vi.mock("../rpc-handlers", () => ({
	isActive: vi.fn((status: string) => ["in-progress", "user-questions", "review-by-user", "review-by-ai"].includes(status)),
	activateTask: vi.fn(),
	moveTask: spies.moveTask,
	runCleanupScript: vi.fn(),
	emitTaskSound: vi.fn(),
	pushAgentClosedTask: vi.fn(),
	getPushMessage: vi.fn(() => spies.push),
	triggerColumnAgentIfNeeded: vi.fn(),
	notifyWatchedTaskStatusChange: vi.fn(),
}));
vi.mock("../scheduled-message-scheduler", async (original) => ({
	...(await original<typeof import("../scheduled-message-scheduler")>()),
	sendMessageImmediately: spies.told,
}));
vi.mock("electrobun/bun", () => ({ Utils: {}, PATHS: {}, Updater: {}, BrowserWindow: class {}, default: {} }));
vi.mock("../git", () => ({ createWorktree: vi.fn(), removeWorktree: vi.fn() }));
vi.mock("../pty-server", () => ({ destroySession: vi.fn() }));
vi.mock("../rpc-handlers/tmux-pty", () => ({
	runDevServer: vi.fn(),
	stopDevServer: vi.fn(),
	restartDevServer: vi.fn(),
	getDevServerStatus: vi.fn(),
}));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../socket-backpressure", () => ({ flushAndEnd: vi.fn(), drainSocket: vi.fn(), pendingWrites: new Map() }));
vi.mock("../settings", () => ({
	loadSettings: vi.fn(() => ({ updateChannel: "stable", taskSortOrder: "oldest-first" })),
	loadSettingsSync: vi.fn(() => ({})),
	saveSettings: vi.fn(),
	recordFavoriteUsages: vi.fn(),
}));
// The decline is judged against the task's merge; that judgement is tested in rpc-handlers.test.ts.
vi.mock("../lifecycle/activities", () => ({ settleDeclinedCompletionMerge: vi.fn(async () => "not-merged") }));

const FIRST = "11111111-1111-4111-8111-111111111111";
const SECOND = "22222222-2222-4222-8222-222222222222";
const THIRD = "33333333-3333-4333-8333-333333333333";
const FOURTH = "44444444-4444-4444-8444-444444444444";

let home: string;

const task = (id: string) => board.tasks.get(id) as Task;
const change = (id: string, updates: Partial<Task>) => board.tasks.set(id, { ...task(id), ...updates });
const storedFiles = () => readdirSync(join(home, "completion-requests"));
const completedIds = () => spies.moveTask.mock.calls.filter(([move]) => move.newStatus === "completed").map(([move]) => move.taskId);

function addTask(id: string, over: Partial<Task> = {}): void {
	board.tasks.set(id, {
		id, seq: board.tasks.size + 1, projectId: "proj-1", title: `Task ${id.slice(0, 1)}`, description: "", status: "in-progress",
		baseBranch: "main", worktreePath: `/tmp/wt-${id.slice(0, 1)}`, branchName: "dev3/task-test", groupId: null, variantIndex: null,
		agentId: null, configId: null, createdAt: new Date().toISOString(), updatedAt: new Date().toISOString(),
		lifecycleStartedAt: "2026-01-01T00:00:00.000Z",
		// Nobody waits for its answer, so its own agent may ask: see completion-request-gate.test.ts.
		origin: { kind: "automation" },
		...over,
	} satisfies Task);
}

/** A dev3 process start: empty memory, the same files and the same board. */
async function startDev3() {
	vi.resetModules();
	const { handleRequest } = await import("../cli-socket-server");
	const requests = await import("../agent-requests");
	const { restoreCompletionRequests } = await import("../completion-request-restore");
	restoreCompletionRequests();
	await requests.completionRequestsRestored();
	const pending = (taskId: string) => requests.listPendingAgentRequests("complete").find((each) => each.taskId === taskId)!.requestId;
	/** Returns once the dialog was pushed; the CLI call itself stays open until the answer. */
	const ask = async (taskId: string, params: Record<string, unknown> = {}) => {
		const pushed = spies.push.mock.calls.length;
		const response = handleRequest({ id: "r", method: "task.requestCompletion", params: { taskId, projectId: "proj-1", ...params } });
		await vi.waitFor(() => expect(spies.push.mock.calls.length).toBeGreaterThan(pushed), { timeout: 10_000 });
		return { response };
	};
	return { ...requests, ask, pending };
}

/** What a page that connects is handed. */
async function dialogs() {
	const { taskLifecycleHandlers } = await import("../rpc-handlers/task-lifecycle");
	const list = await taskLifecycleHandlers.listPendingCompletionRequests();
	return list.sort((a, b) => a.taskId.localeCompare(b.taskId));
}

beforeEach(() => {
	vi.clearAllMocks();
	home = mkdtempSync(join(tmpdir(), "dev3-completion-restart-"));
	vi.stubEnv("DEV3_HOME", home);
	board.project = {
		id: "proj-1", name: "Test Project", path: "/tmp/test-project", setupScript: "", devScript: "", cleanupScript: "",
		defaultBaseBranch: "main", createdAt: new Date().toISOString(),
	} satisfies Project;
	board.tasks.clear();
	spies.moveTask.mockImplementation(async ({ taskId, newStatus }: { taskId: string; newStatus: Task["status"] }) => {
		change(taskId, { status: newStatus });
		return task(taskId);
	});
	spies.told.mockResolvedValue({ status: "delivered", spilledPath: null, messageId: "m" });
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(home, { recursive: true, force: true });
});

describe("a completion request across a dev3 restart", { timeout: 30_000 }, () => {
	it("does not strand the user's answer: every unanswered request comes back once, restart after restart", async () => {
		for (const id of [FIRST, SECOND, THIRD]) addTask(id);
		let dev3 = await startDev3();
		for (const id of [FIRST, SECOND, THIRD]) await dev3.ask(id);
		const asked = await dialogs();
		expect(asked.map((each) => each.taskId)).toEqual([FIRST, SECOND, THIRD]);

		await startDev3();
		expect(await dialogs()).toEqual(asked);

		dev3 = await startDev3();
		await dev3.ask(FIRST);
		expect(await dialogs()).toEqual(asked);
		expect(storedFiles()).toHaveLength(3);
	});

	it("does not ask the user again about a request that was answered or withdrawn", async () => {
		for (const id of [FIRST, SECOND, THIRD]) addTask(id);
		const dev3 = await startDev3();
		for (const id of [FIRST, SECOND, THIRD]) await dev3.ask(id);
		// The move never lands, so only the answer itself can keep a request from returning.
		spies.moveTask.mockImplementation(async ({ taskId }: { taskId: string }) => task(taskId));
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: true });
		dev3.resolveAgentRequest(dev3.pending(SECOND), { approved: false });
		dev3.withdrawCompletionRequest(THIRD);

		await startDev3();
		expect(await dialogs()).toEqual([]);
		expect(storedFiles()).toEqual([]);
	});

	it("does not offer to close a run the request was not about, and one damaged file costs only itself", async () => {
		for (const id of [FIRST, SECOND, THIRD, FOURTH]) addTask(id);
		const dev3 = await startDev3();
		for (const id of [FIRST, SECOND, THIRD, FOURTH]) await dev3.ask(id);
		change(FIRST, { status: "completed" });
		board.tasks.delete(SECOND);
		change(THIRD, { lifecycleStartedAt: "2026-02-02T00:00:00.000Z" });
		const damaged = "55555555-5555-4555-8555-555555555555.999999999-deadbeef.json";
		writeFileSync(join(home, "completion-requests", damaged), "{");

		await startDev3();
		expect((await dialogs()).map((each) => each.taskId)).toEqual([FOURTH]);
		expect(storedFiles()).toHaveLength(2);
		expect(storedFiles()).toContain(damaged);
	});

	it("carries out the late answer on exactly the task it was given for", async () => {
		addTask(FIRST);
		addTask(SECOND);
		const before = await startDev3();
		for (const id of [FIRST, SECOND]) await before.ask(id, { sourceTaskId: id });
		await vi.waitFor(() => expect([task(FIRST).status, task(SECOND).status]).toEqual(["user-questions", "user-questions"]));

		const dev3 = await startDev3();
		dev3.resolveAgentRequest(dev3.pending(SECOND), { approved: false });
		await vi.waitFor(() => expect(task(SECOND).status).toBe("review-by-user"));
		expect(completedIds()).toEqual([]);
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: true });
		await vi.waitFor(() => expect(task(FIRST).status).toBe("completed"));
		expect(completedIds()).toEqual([FIRST]);
		expect(task(SECOND).status).toBe("review-by-user");
	});

	it("does not tell a dev3 conversation its restored request is gone, and still hands it the answer", async () => {
		addTask(FIRST, { agentId: "builtin-dev3", status: "review-by-user" });
		const before = await startDev3();
		const { dev3AgentProofEnv } = await import("../harness-sender");
		const { response } = await before.ask(FIRST, { sourceTaskId: FIRST, detach: true, sourceDev3Proof: dev3AgentProofEnv(FIRST).DEV3_AGENT_PROOF });
		expect((await response).data).toEqual({ pending: true });
		// The process that asked is dead.
		change(FIRST, { awaitedApprovals: task(FIRST).awaitedApprovals!.map((each) => ({ ...each, pid: 999_999_999 })) });

		const dev3 = await startDev3();
		const { announceLostApprovals } = await import("../cli-socket/approval-answers");
		await announceLostApprovals(board.project as Project, task(FIRST));
		expect(spies.told).not.toHaveBeenCalled();
		expect(task(FIRST).awaitedApprovals).toEqual([expect.objectContaining({ pid: process.pid })]);

		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: false });
		await vi.waitFor(() => expect(spies.told).toHaveBeenCalledTimes(1));
		expect(spies.told.mock.calls[0]![1]).toContain("declined to complete this task");
		await vi.waitFor(() => expect(task(FIRST).awaitedApprovals).toBeNull());
	});
});
