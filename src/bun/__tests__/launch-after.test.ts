import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { LaunchAfter, Task } from "../../shared/types";

// An in-memory tasks file: `updateTaskWith` applies the mutator the way the real
// locked read-modify-write does, so "fires exactly once" is tested for real.
let store: Task[] = [];
vi.mock("../data", () => ({
	updateTaskWith: vi.fn(async (_project: unknown, taskId: string, mutator: (t: Task) => { updates: Partial<Task>; result: unknown }) => {
		const i = store.findIndex((t) => t.id === taskId);
		const { updates, result } = await mutator(store[i]);
		store[i] = { ...store[i], ...updates };
		return { task: store[i], result };
	}),
	updateTask: vi.fn(async (_project: unknown, taskId: string, updates: Partial<Task>) => {
		const i = store.findIndex((t) => t.id === taskId);
		store[i] = { ...store[i], ...updates };
		return store[i];
	}),
	getTask: vi.fn(async (_project: unknown, taskId: string) => store.find((t) => t.id === taskId)),
	loadTasks: vi.fn(async () => store.filter((t) => dev3.on || t.agentId !== "builtin-dev3").map((t) => ({ ...t }))),
	loadHiddenHarnessTasks: vi.fn(async () => store.filter((t) => !dev3.on && t.agentId === "builtin-dev3").map((t) => ({ ...t }))),
}));
const dev3 = vi.hoisted(() => ({ on: true, signedIn: true }));
vi.mock("../harness-visibility", () => ({ isOwnHarnessEnabled: () => dev3.on, isHiddenHarnessTask: (t: Task) => !dev3.on && t.agentId === "builtin-dev3" }));
vi.mock("../settings", () => ({ loadSettings: vi.fn(async () => ({})), loadSettingsSync: vi.fn(() => ({})) }));
vi.mock("../harness/accounts", () => ({ harnessComposerAccounts: () => ({ accounts: [{ id: "x", signedIn: dev3.signedIn, signIns: [] }], activeId: "x" }) }));
vi.mock("../coordinator-dev3-readiness", () => ({ accountModels: async () => [{ provider: "mock", id: "m", name: "M" }] }));
const { moveTask, launchTaskWithAgentChoice, requestAgentLaunchApproval, pushMessage, pushCliAttention, getPullRequestSnapshot, resolveTaskAcrossProjects, validateLaunchVariant } = vi.hoisted(() => ({
	moveTask: vi.fn(async (_params: unknown): Promise<unknown> => undefined),
	launchTaskWithAgentChoice: vi.fn(async (_params: unknown): Promise<unknown> => []),
	requestAgentLaunchApproval: vi.fn(async (_params: unknown): Promise<unknown> => ({ approved: true })),
	pushMessage: vi.fn(),
	pushCliAttention: vi.fn(),
	getPullRequestSnapshot: vi.fn(),
	resolveTaskAcrossProjects: vi.fn(async (_id: string): Promise<unknown> => null),
	validateLaunchVariant: vi.fn(async (v: unknown): Promise<unknown> => v),
}));
vi.mock("../rpc-handlers/task-lifecycle", () => ({ moveTask, launchTaskWithAgentChoice }));
vi.mock("../cli-socket/approvals", () => ({ requestAgentLaunchApproval }));
vi.mock("../rpc-handlers/shared-pure", () => ({ getPushMessage: () => pushMessage }));
vi.mock("../rpc-handlers/shared", () => ({ pushCliAttention }));
vi.mock("../github-pr-status", () => ({ getPullRequestSnapshot }));
vi.mock("../cli-socket/task-resolution", () => ({ resolveTaskAcrossProjects }));
vi.mock("../cli-agent-spawn", () => ({ validateLaunchVariant }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

// An earlier file in the same vm worker may have loaded launch-after against its own
// `../data` mock; drop that cached graph so this file's mocks apply.
vi.resetModules();
const { _resetLaunchAfterState, _settleLaunchAfterProbes, setLaunchAfterPreApproved, evaluateLaunchAfter, LAUNCH_AFTER_PROBE_INTERVAL_MS, launchAfterRefusal, tickLaunchAfter } = await import("../launch-after");

const project = { id: "proj-1", path: "/repo" } as never;

function task(overrides: Partial<Task> & { id: string }): Task {
	return { projectId: "proj-1", seq: 1, status: "todo", ...overrides } as Task;
}

function cond(overrides: Partial<LaunchAfter> = {}): LaunchAfter {
	return { taskId: "a", seq: 1, until: "completed", armedAt: "2026-11-04T10:00:00.000Z", ...overrides };
}

async function tick(now = Date.now()) {
	await tickLaunchAfter(project, store.map((t) => ({ ...t })), now);
	await _settleLaunchAfterProbes();
	for (let i = 0; i < 5; i++) await Promise.resolve();
}

beforeEach(() => {
	_resetLaunchAfterState();
});

afterEach(() => {
	vi.clearAllMocks();
	store = [];
});

describe("start-after tick", () => {
	it("launches once when the prerequisite completes, and never again", async () => {
		store = [task({ id: "a", status: "in-progress" }), task({ id: "b", seq: 2, launchAfter: cond() })];
		await tick();
		expect(moveTask).not.toHaveBeenCalled();

		store[0] = { ...store[0], status: "completed" };
		await tick();
		await tick();
		expect(moveTask).toHaveBeenCalledTimes(1);
		expect(moveTask).toHaveBeenCalledWith(expect.objectContaining({ taskId: "b", newStatus: "in-progress", explicitLaunch: true }));
		expect(store[1].launchAfter).toBeNull();
	});

	it("never launches after a cancelled prerequisite, and lights attention with the reason", async () => {
		store = [task({ id: "a", status: "cancelled" }), task({ id: "b", seq: 2, launchAfter: cond() })];
		await tick();
		await tick();
		expect(moveTask).not.toHaveBeenCalled();
		expect(store[1].launchAfter).toBeNull();
		expect(store[1].preparationError).toBe("Did not start: task #1, which this task waited for, was cancelled.");
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
		expect(pushCliAttention).toHaveBeenCalledWith(expect.objectContaining({ taskId: "b", reason: store[1].preparationError }));
	});

	it("routes an agent-armed condition through the launch approval dialog, with its agent preselected", async () => {
		const armedBy = { taskId: "c", seq: 9, title: "Coordinator" };
		const variant = { agentId: "claude", configId: "opus" };
		store = [task({ id: "a", status: "completed" }), task({ id: "b", seq: 2, launchAfter: cond({ armedBy, variant }) })];
		await tick();
		expect(moveTask).not.toHaveBeenCalled();
		expect(requestAgentLaunchApproval).toHaveBeenCalledWith(expect.objectContaining({ requester: armedBy, suggested: variant, targetStatus: "in-progress" }));
	});

	it("leaves a declined start in To Do and never asks again", async () => {
		requestAgentLaunchApproval.mockResolvedValue({ approved: false });
		store = [task({ id: "a", status: "completed" }), task({ id: "b", seq: 2, launchAfter: cond({ armedBy: { taskId: "c", seq: 9 } }) })];
		await tick();
		await tick();
		expect(requestAgentLaunchApproval).toHaveBeenCalledTimes(1);
		expect(moveTask).not.toHaveBeenCalled();
		expect(store[1]).toMatchObject({ status: "todo", launchAfter: null });
		expect(store[1].preparationError).toBeUndefined();
	});
});

describe("start-after until merged", () => {
	const merged = { prNumber: 7, prStatusCache: { number: 7, mergeState: { state: "MERGED" } } } as Partial<Task>;

	it("waits while the PR is open, then fires when the poller records the merge", async () => {
		store = [
			task({ id: "a", status: "review-by-user", prNumber: 7, prStatusCache: { number: 7, mergeState: { state: "OPEN" } } as never }),
			task({ id: "b", seq: 2, launchAfter: cond({ until: "merged" }) }),
		];
		await tick();
		expect(moveTask).not.toHaveBeenCalled();
		store[0] = { ...store[0], ...merged };
		await tick();
		expect(moveTask).toHaveBeenCalledTimes(1);
		expect(getPullRequestSnapshot).not.toHaveBeenCalled();
	});

	it("asks GitHub at most once per interval for a completed task whose merge was never seen", async () => {
		getPullRequestSnapshot.mockResolvedValue({ state: "OPEN" });
		store = [task({ id: "a", status: "completed", prNumber: 7 }), task({ id: "b", seq: 2, launchAfter: cond({ until: "merged" }) })];
		const t0 = 1_000_000;
		await tick(t0);
		await tick(t0 + 30_000);
		expect(getPullRequestSnapshot).toHaveBeenCalledTimes(1);
		getPullRequestSnapshot.mockResolvedValue({ state: "MERGED" });
		await tick(t0 + LAUNCH_AFTER_PROBE_INTERVAL_MS);
		expect(getPullRequestSnapshot).toHaveBeenCalledTimes(2);
		expect(moveTask).toHaveBeenCalledTimes(1);
	});

	it("gives up when the completed task's PR was closed without merging", async () => {
		getPullRequestSnapshot.mockResolvedValue({ state: "CLOSED" });
		store = [task({ id: "a", status: "completed", prNumber: 7 }), task({ id: "b", seq: 2, launchAfter: cond({ until: "merged" }) })];
		await tick();
		expect(moveTask).not.toHaveBeenCalled();
		expect(store[1].preparationError).toBe("Did not start: the pull request of task #1 was closed without merging.");
	});
});

describe("launchAfterRefusal", () => {
	const a = task({ id: "a", status: "in-progress" });
	const b = task({ id: "b", seq: 2 });

	it("refuses a self-reference, a direct cycle and a longer cycle", () => {
		expect(launchAfterRefusal(b, b, "completed", [a, b]), "self").toMatch(/itself/);
		const aWaitsB = task({ id: "a", status: "todo", launchAfter: cond({ taskId: "b", seq: 2 }) });
		expect(launchAfterRefusal(b, aWaitsB, "completed", [aWaitsB, b]), "direct").toMatch(/never start/);
		const c = task({ id: "c", seq: 3, launchAfter: cond({ taskId: "b", seq: 2 }) });
		const aWaitsC = task({ id: "a", status: "todo", launchAfter: cond({ taskId: "c", seq: 3 }) });
		expect(launchAfterRefusal(b, aWaitsC, "completed", [aWaitsC, b, c]), "longer").toMatch(/never start/);
	});
});

describe("start-after review fixes", () => {
	it("does not start a task the user started by hand between the tick's read and the claim", async () => {
		store = [task({ id: "a", status: "completed" }), task({ id: "b", seq: 2, launchAfter: cond() })];
		const snapshot = store.map((t) => ({ ...t }));
		store[1] = { ...store[1], status: "in-progress" };
		await tickLaunchAfter(project, snapshot);
		expect(moveTask).not.toHaveBeenCalled();
		expect(pushCliAttention).not.toHaveBeenCalled();
		expect(store[1].preparationError).toBeUndefined();
		expect(store[1].launchAfter).toBeNull();
	});
});

describe("start-after with variants", () => {
	const v1 = (o: Partial<Task> = {}) => task({ id: "a", seq: 1, groupId: "g", variantIndex: 1, ...o });
	const v2 = (o: Partial<Task> = {}) => task({ id: "a2", seq: 1, groupId: "g", variantIndex: 2, ...o });

	it("waits while another variant runs, fires on any completion, abandons only when all are cancelled, probes every PR", () => {
		const members = [v1({ status: "cancelled" }), v2({ status: "in-progress" })];
		expect(evaluateLaunchAfter(cond(), members), "running, completed").toEqual({ kind: "wait" });
		expect(evaluateLaunchAfter(cond({ until: "merged" }), members), "running, merged").toEqual({ kind: "wait" });
		expect(evaluateLaunchAfter(cond(), [v1({ status: "cancelled" }), v2({ status: "completed" })]), "one completed").toEqual({ kind: "fire" });
		expect(evaluateLaunchAfter(cond(), [v1({ status: "cancelled" }), v2({ status: "cancelled" })]), "all cancelled").toEqual({ kind: "abandon", reason: "cancelled" });
		expect(evaluateLaunchAfter(cond({ until: "merged" }), [v1({ status: "completed", prNumber: 7 }), v2({ status: "completed", prNumber: 8 })]), "probe")
			.toEqual({ kind: "probe", prNumbers: [7, 8] });
	});
});

describe("start-after inherits the prerequisite's agent and login", () => {
	const ran = { agentId: "claude", configId: "opus", accountId: "work" };

	it("starts a person-armed condition on the agent, config and account the prerequisite ran on", async () => {
		store = [task({ id: "a", status: "completed", ...ran }), task({ id: "b", seq: 2, launchAfter: cond() })];
		await tick();
		expect(moveTask).not.toHaveBeenCalled();
		expect(launchTaskWithAgentChoice).toHaveBeenCalledWith(expect.objectContaining({ taskId: "b", choice: { variants: [ran] } }));
	});

	it("follows a dev3 Agent run on dev3 Agent, in Ask on someone else's code, and starts nothing when it cannot", async () => {
		const never = "dev3-never-ask|model=mock/m";
		const run = async (waiting: Partial<Task> = {}) => {
			launchTaskWithAgentChoice.mockClear();
			store = [task({ id: "a", status: "completed", agentId: "builtin-dev3", configId: never }), task({ id: "b", seq: 2, launchAfter: cond(), ...waiting })];
			await tick();
			return launchTaskWithAgentChoice.mock.calls.map(([params]) => (params as { choice: { variants: unknown[] } }).choice.variants);
		};
		try {
			expect(await run()).toEqual([[{ agentId: "builtin-dev3", configId: never }]]);
			expect(await run({ foreignCode: true })).toEqual([[{ agentId: "builtin-dev3", configId: "dev3-ask-changes|model=mock/m" }]]);
			dev3.signedIn = false;
			expect(await run()).toEqual([]);
			expect(store[1].preparationError).toContain("not signed in");
			dev3.on = false;
			expect(await run()).toEqual([]);
			expect(store[1].preparationError).toContain("is off");
			expect(moveTask).not.toHaveBeenCalled();
		} finally {
			Object.assign(dev3, { on: true, signedIn: true });
		}
	});
});

describe("start without asking", () => {
	const armedBy = { taskId: "c", seq: 9 };

	it("fires an agent-armed condition the user pre-approved without the dialog, still as that agent's launch", async () => {
		store = [task({ id: "a", status: "completed" }), task({ id: "b", seq: 2, launchAfter: cond({ armedBy, preApproved: true }) })];
		await tick();
		expect(moveTask).not.toHaveBeenCalled();
		expect(requestAgentLaunchApproval).toHaveBeenCalledWith(expect.objectContaining({ requester: armedBy, preApproved: true }));
	});

	it("does not skip the dialog when the box was unticked after the tick read the condition", async () => {
		store = [task({ id: "a", status: "completed" }), task({ id: "b", seq: 2, launchAfter: cond({ armedBy, preApproved: true }) })];
		const snapshot = store.map((t) => ({ ...t }));
		await setLaunchAfterPreApproved(project, "b", "2026-11-04T10:00:00.000Z", false);
		await tickLaunchAfter(project, snapshot);
		expect(requestAgentLaunchApproval).not.toHaveBeenCalled();
		await tick();
		expect(requestAgentLaunchApproval).toHaveBeenCalledTimes(1);
		expect(requestAgentLaunchApproval.mock.calls[0]![0]).not.toHaveProperty("preApproved");
	});
});
