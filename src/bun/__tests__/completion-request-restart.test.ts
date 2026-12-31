import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Project, Task } from "../../shared/types";

const board = vi.hoisted(() => ({ project: null as unknown, tasks: new Map<string, unknown>(), unreadable: false, whileChecking: () => {} }));
const spies = vi.hoisted(() => ({ moveTask: vi.fn(), push: vi.fn(), told: vi.fn() }));
const disk = vi.hoisted(() => ({ refusesDeletes: false, refusesEmptying: false }));

vi.mock("node:fs", async (original) => {
	const real = await original<typeof import("node:fs")>();
	const refuse = (refused: boolean, path: unknown) => {
		if (refused && String(path).includes("completion-requests")) throw Object.assign(new Error("operation not permitted"), { code: "EPERM" });
	};
	const rmSync: typeof real.rmSync = (path, options) => {
		refuse(disk.refusesDeletes, path);
		real.rmSync(path, options);
	};
	const truncateSync: typeof real.truncateSync = (path, length) => {
		refuse(disk.refusesEmptying, path);
		real.truncateSync(path, length);
	};
	return { ...real, rmSync, truncateSync, default: { ...real, rmSync, truncateSync } };
});

vi.mock("../data", () => ({
	getProject: vi.fn(async () => board.project),
	loadProjects: vi.fn(async () => [board.project]),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(async () => [...board.tasks.values()]),
	getTask: vi.fn(async (_project: unknown, id: string) => board.tasks.get(id)),
	findTaskStrict: vi.fn(async (_projectId: string, id: string) => {
		if (board.unreadable) throw new Error("tasks.json cannot be read");
		board.whileChecking();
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
	moveTaskIf: vi.fn(async (move: { taskId: string }, guard: (task: Task) => boolean) => {
		const current = board.tasks.get(move.taskId) as Task;
		return guard(current) ? spies.moveTask(move) : current;
	}),
	// Slower than a timer tick, like the real one: it reads the board.
	noticeRefusedApproval: vi.fn(() => new Promise<void>((done) => setTimeout(done, 5))),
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
/** What another dev3 does to a request it outdates. */
const deleteStoredFiles = () => {
	for (const name of storedFiles()) rmSync(join(home, "completion-requests", name));
};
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
	const { completionRequestsRestored, listPendingAgentRequests } = await import("../agent-requests");
	await completionRequestsRestored();
	return listPendingAgentRequests("complete").sort((a, b) => a.taskId.localeCompare(b.taskId));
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
	board.unreadable = false;
	board.whileChecking = () => {};
	disk.refusesDeletes = false;
	disk.refusesEmptying = false;
	spies.moveTask.mockImplementation(async ({ taskId, newStatus }: { taskId: string; newStatus: Task["status"] }) => {
		change(taskId, { status: newStatus });
		return task(taskId);
	});
	spies.told.mockResolvedValue({ status: "delivered", spilledPath: null, messageId: "m" });
});

afterEach(() => {
	vi.useRealTimers();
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
		// An older file of the same task under another owner: the answer covers it too.
		const own = storedFiles().find((name) => name.includes(FIRST))!;
		copyFileSync(join(home, "completion-requests", own), join(home, "completion-requests", own.replace(/\d+-[0-9a-f]+\.json$/, "999999999-deadbeef.json")));
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: true });
		dev3.resolveAgentRequest(dev3.pending(SECOND), { approved: false });
		dev3.withdrawCompletionRequest(THIRD);

		await startDev3();
		expect(await dialogs()).toEqual([]);
		expect(storedFiles()).toEqual([]);
	});

	it("does not bring back an answered or withdrawn request whose file could not be deleted", async () => {
		for (const id of [FIRST, SECOND, THIRD]) addTask(id);
		const dev3 = await startDev3();
		for (const id of [FIRST, SECOND, THIRD]) await dev3.ask(id);
		disk.refusesDeletes = true;
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: false });
		dev3.withdrawCompletionRequest(SECOND);

		await startDev3();
		expect((await dialogs()).map((each) => each.taskId)).toEqual([THIRD]);
		expect(storedFiles()).toHaveLength(3);
	});

	it("does not offer to close a run the request was not about, and one damaged file costs only itself", async () => {
		for (const id of [FIRST, SECOND, THIRD, FOURTH]) addTask(id);
		const dev3 = await startDev3();
		for (const id of [FIRST, SECOND, THIRD, FOURTH]) await dev3.ask(id);
		change(FIRST, { status: "completed" });
		board.tasks.delete(SECOND);
		change(THIRD, { lifecycleStartedAt: "2026-02-02T00:00:00.000Z" });
		const damaged = "55555555-5555-4555-8555-555555555555.66666666-6666-4666-8666-666666666666.1.999999999-deadbeef.json";
		writeFileSync(join(home, "completion-requests", damaged), "{");

		await startDev3();
		expect((await dialogs()).map((each) => each.taskId)).toEqual([FOURTH]);
		expect(storedFiles()).toHaveLength(2);
		expect(storedFiles()).toContain(damaged);
	});

	it("does not bring back another dev3's request for a task that got new work here", async () => {
		for (const id of [FIRST, SECOND]) addTask(id);
		const other = await startDev3();
		for (const id of [FIRST, SECOND]) await other.ask(id);
		const names = storedFiles();
		for (const name of names) renameSync(join(home, "completion-requests", name), join(home, name));
		const dev3 = await startDev3();
		// Appears under another owner after this start, so it was never loaded here.
		for (const name of names) renameSync(join(home, name), join(home, "completion-requests", name.replace(/\d+-[0-9a-f]+\.json$/, "999999999-deadbeef.json")));
		dev3.withdrawCompletionRequest(FIRST);

		await startDev3();
		expect((await dialogs()).map((each) => each.taskId)).toEqual([SECOND]);
	});

	it("does not complete a task whose description changed while dev3 was off", async () => {
		for (const id of [FIRST, SECOND]) addTask(id, { status: "todo", worktreePath: null, description: "fix the typo" });
		const before = await startDev3();
		for (const id of [FIRST, SECOND]) await before.ask(id);
		change(FIRST, { description: "rewrite the parser" });

		const dev3 = await startDev3();
		expect((await dialogs()).map((each) => each.taskId)).toEqual([SECOND]);
		dev3.resolveAgentRequest(dev3.pending(SECOND), { approved: true });
		await vi.waitFor(() => expect(task(SECOND).status).toBe("completed"));
		expect(completedIds()).toEqual([SECOND]);
	});

	it("does not complete a task rewritten after the restore, and lets a fresh ask through", async () => {
		addTask(FIRST, { status: "todo", worktreePath: null, description: "fix the typo" });
		await (await startDev3()).ask(FIRST);
		const dev3 = await startDev3();
		const restored = dev3.pending(FIRST);
		change(FIRST, { description: "rewrite the parser" });
		dev3.resolveAgentRequest(restored, { approved: true });
		await vi.waitFor(() => expect(dev3.getAgentRequestState("complete", FIRST)).toMatchObject({ requestId: restored, approved: false, newWork: true }));
		expect(completedIds()).toEqual([]);

		await dev3.ask(FIRST);
		const reviewed = dev3.pending(FIRST);
		change(FIRST, { description: "rewrite the parser and its tests" });
		await dev3.ask(FIRST);
		expect(dev3.pending(FIRST)).not.toBe(reviewed);
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: true });
		await vi.waitFor(() => expect(completedIds()).toEqual([FIRST]));
	});

	it("does not let an ask about the new description join one about the old that registered in the meantime", async () => {
		addTask(FIRST, { description: "rewrite the parser" });
		addTask(SECOND);
		const dev3 = await startDev3();
		const data = await import("../data");
		const tasks = () => [...board.tasks.values()] as Task[];
		let older = "";
		// The first read finds the task; the second looks up who asks, and the older ask registers during it.
		vi.mocked(data.loadTasks).mockImplementationOnce(async () => tasks()).mockImplementationOnce(async () => {
			older = dev3.createAgentRequest("complete", FIRST, "proj-1", { dialog: {} as never, persist: { run: {} as never, description: "fix the typo" } }).requestId;
			return tasks();
		});
		const { response } = await dev3.ask(FIRST, { sourceTaskId: SECOND });
		await vi.waitFor(() => expect(["", older]).not.toContain(dev3.pending(FIRST)));
		expect(older).not.toBe("");
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: true });
		expect((await response).data).toMatchObject({ approved: true });
		expect(completedIds()).toEqual([FIRST]);
	});

	it("shows no dialog for an ask whose task was rewritten and asked about again while it was being looked up", async () => {
		addTask(FIRST, { description: "fix the typo" });
		addTask(SECOND);
		const dev3 = await startDev3();
		const data = await import("../data");
		const { handleRequest } = await import("../cli-socket-server");
		const tasks = () => [...board.tasks.values()] as Task[];
		let newer = "";
		vi.mocked(data.loadTasks).mockImplementationOnce(async () => tasks()).mockImplementationOnce(async () => {
			change(FIRST, { description: "rewrite the parser" });
			newer = dev3.createAgentRequest("complete", FIRST, "proj-1", { dialog: {} as never, persist: { run: {} as never, description: "rewrite the parser" } }).requestId;
			return tasks();
		});
		const late = await handleRequest({ id: "r", method: "task.requestCompletion", params: { taskId: FIRST, projectId: "proj-1", sourceTaskId: SECOND } });
		expect(late.data).toMatchObject({ approved: false, newWork: true });
		expect(dev3.pending(FIRST)).toBe(newer);
		expect(spies.push).not.toHaveBeenCalledWith("agentCompletionRequested", expect.anything());
	});

	it("sends a waiting agent back to work when its yes came after the description changed", async () => {
		addTask(FIRST, { description: "fix the typo" });
		const dev3 = await startDev3();
		const { response } = await dev3.ask(FIRST, { sourceTaskId: FIRST });
		await vi.waitFor(() => expect(task(FIRST).status).toBe("user-questions"));
		change(FIRST, { description: "rewrite the parser" });
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: true });
		expect((await response).data).toMatchObject({ approved: false, newWork: true });
		expect(task(FIRST).status).toBe("in-progress");
	});

	it("does not show a request another dev3 withdrew while the board was being read", async () => {
		addTask(FIRST);
		await (await startDev3()).ask(FIRST);
		board.whileChecking = deleteStoredFiles;

		await startDev3();
		expect(await dialogs()).toEqual([]);
	});

	it("does not bring back a request another dev3 withdrew when its card is parked afterwards", async () => {
		addTask(FIRST);
		const dev3 = await startDev3();
		// The withdrawal lands between the dialog and the card's move, which rewrites the stored request.
		spies.push.mockImplementation((event: string) => {
			if (event === "agentCompletionRequested") deleteStoredFiles();
		});
		await dev3.ask(FIRST, { sourceTaskId: FIRST });
		await vi.waitFor(() => expect(task(FIRST).status).toBe("user-questions"));
		spies.push.mockReset();

		await startDev3();
		expect(await dialogs()).toEqual([]);
	});

	it("keeps another dev3's newer request when an older one is declined, and drops that dev3's older one", async () => {
		addTask(FIRST);
		const dev3 = await startDev3();
		await dev3.ask(FIRST);
		const folder = join(home, "completion-requests");
		const record = JSON.parse(readFileSync(join(folder, storedFiles()[0]!), "utf8"));
		const storeForeign = (createdAt: number) => {
			const requestId = randomUUID();
			const name = `${requestId}.${FIRST}.${createdAt}.999999999-deadbeef.json`;
			writeFileSync(join(folder, name), JSON.stringify({ ...record, requestId, createdAt }));
			return name;
		};
		storeForeign(record.createdAt - 1000);
		const newer = storeForeign(record.createdAt + 1000);

		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: false });
		expect(storedFiles()).toEqual([newer]);
	});

	it("completes nothing on a yes given after another dev3 withdrew the request", async () => {
		addTask(FIRST);
		await (await startDev3()).ask(FIRST);
		const dev3 = await startDev3();
		const { response } = await dev3.ask(FIRST);
		deleteStoredFiles();
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: true });

		expect((await response).data).toMatchObject({ approved: false, stale: true, newWork: true });
		expect(completedIds()).toEqual([]);
	});

	it("gives a fresh ask its own request when another dev3 withdrew the one still open", async () => {
		addTask(FIRST);
		const dev3 = await startDev3();
		const first = await dev3.ask(FIRST);
		deleteStoredFiles();
		const second = await dev3.ask(FIRST);
		expect((await first.response).data).toMatchObject({ approved: false, stale: true, newWork: true });

		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: true });
		expect((await second.response).data).toMatchObject({ approved: true });
		expect(completedIds()).toEqual([FIRST]);
	});

	it("removes an ended request once the disk works again, and leaves one asked in the meantime", async () => {
		addTask(FIRST);
		const dev3 = await startDev3();
		await dev3.ask(FIRST);
		vi.useFakeTimers();
		disk.refusesDeletes = disk.refusesEmptying = true;
		dev3.withdrawCompletionRequest(FIRST);
		disk.refusesDeletes = disk.refusesEmptying = false;
		vi.advanceTimersByTime(1);
		await dev3.ask(FIRST);
		const later = dev3.pending(FIRST);
		expect(storedFiles()).toHaveLength(2);

		vi.advanceTimersByTime(30_000);
		vi.useRealTimers();
		expect(storedFiles()).toEqual([expect.stringContaining(later)]);
		await startDev3();
		expect((await dialogs()).map((each) => each.requestId)).toEqual([later]);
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

	it.each([false, true])("counts a completion as the agent's that asked, though a person joined its request (restart: %s)", async (restart) => {
		addTask(FIRST);
		let dev3 = await startDev3();
		await dev3.ask(FIRST, { sourceTaskId: FIRST });
		if (restart) dev3 = await startDev3();
		await dev3.ask(FIRST);
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: true });

		await vi.waitFor(() => expect(task(FIRST).status).toBe("completed"));
		// Whichever waiter gets there first, its move names the agent.
		await vi.waitFor(() => expect(completedIds()).toHaveLength(restart ? 1 : 2));
		for (const [move] of spies.moveTask.mock.calls.filter(([each]) => each.newStatus === "completed")) expect(move.launchSource).toBe("agent");
	});

	it("takes the card out of Has Questions on a late decline, though another task's agent asked first", async () => {
		addTask(FIRST);
		addTask(SECOND);
		const before = await startDev3();
		await before.ask(FIRST, { sourceTaskId: SECOND });
		await before.ask(FIRST, { sourceTaskId: FIRST });
		await vi.waitFor(() => expect(task(FIRST).status).toBe("user-questions"));

		const dev3 = await startDev3();
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: false });
		await vi.waitFor(() => expect(task(FIRST).status).toBe("review-by-user"));
	});

	it("tries a failing approved move once, and tells the CLI that joined the restored request", async () => {
		addTask(FIRST);
		await (await startDev3()).ask(FIRST);
		const dev3 = await startDev3();
		const { response } = await dev3.ask(FIRST);
		spies.moveTask.mockRejectedValue(new Error("the worktree is busy"));
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: true });

		expect(await response).toMatchObject({ ok: false, error: expect.stringContaining("the worktree is busy") });
		expect(completedIds()).toEqual([FIRST]);
	});

	it("does not bring back a request that new work withdrew while the board could not be read", async () => {
		addTask(FIRST);
		await (await startDev3()).ask(FIRST);

		board.unreadable = true;
		const dev3 = await startDev3();
		board.unreadable = false;
		expect(await dialogs()).toEqual([]);
		expect(storedFiles()).toHaveLength(1);
		dev3.withdrawCompletionRequest(FIRST);

		await startDev3();
		expect(await dialogs()).toEqual([]);
		expect(storedFiles()).toEqual([]);
	});

	/** A dev3 conversation asked, and the process it asked is dead. */
	async function chatAsksThenDev3Dies() {
		addTask(FIRST, { agentId: "builtin-dev3", status: "review-by-user" });
		const before = await startDev3();
		const { dev3AgentProofEnv } = await import("../harness-sender");
		const { response } = await before.ask(FIRST, { sourceTaskId: FIRST, detach: true, sourceDev3Proof: dev3AgentProofEnv(FIRST).DEV3_AGENT_PROOF });
		expect((await response).data).toEqual({ pending: true });
		change(FIRST, { awaitedApprovals: task(FIRST).awaitedApprovals!.map((each) => ({ ...each, pid: 999_999_999 })) });
	}

	it("does not tell a dev3 conversation its restored request is gone, and still hands it the answer", async () => {
		await chatAsksThenDev3Dies();
		const dev3 = await startDev3();
		const { resumeAwaitedApprovals } = await import("../cli-socket/approval-answers");
		await resumeAwaitedApprovals(board.project as Project, task(FIRST));
		expect(spies.told).not.toHaveBeenCalled();
		expect(task(FIRST).awaitedApprovals).toEqual([expect.objectContaining({ pid: process.pid })]);

		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: false });
		await vi.waitFor(() => expect(spies.told).toHaveBeenCalledTimes(1));
		expect(spies.told.mock.calls[0]![1]).toContain("declined to complete this task");
		await vi.waitFor(() => expect(task(FIRST).awaitedApprovals).toBeNull());
	});

	it("hands a dev3 conversation the decline given before it was rehydrated, not word that the request is gone", async () => {
		await chatAsksThenDev3Dies();
		const dev3 = await startDev3();
		dev3.resolveAgentRequest(dev3.pending(FIRST), { approved: false });
		const { resumeAwaitedApprovals } = await import("../cli-socket/approval-answers");
		await resumeAwaitedApprovals(board.project as Project, task(FIRST));
		await vi.waitFor(() => expect(task(FIRST).awaitedApprovals).toBeNull());
		expect(spies.told.mock.calls.map(([, text]) => text)).toEqual([expect.stringContaining("declined to complete this task")]);
	});
});
