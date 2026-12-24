/**
 * The whole route of a To Do retry over a folder a Cancel kept, from the input a single-variant
 * start sends (`spawnVariants`, count 1). Drives the REAL transition table through the REAL executor
 * against a real git repo; only processes, the task store and the terminal launch are doubles.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Project, Task } from "../../../shared/types";
import type { LifecycleEvent, LifecycleState } from "../events";
import type { LifecycleExecutionContext } from "../executor";

const TEST_HOME = vi.hoisted(() => {
	Object.assign(process.env, { GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "maintenance.auto", GIT_CONFIG_VALUE_0: "false" });
	return `${process.env.DEV3_TEST_ROOT}/retained-retry-route`;
});

vi.mock("../../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));
vi.mock("../../paths", () => ({ DEV3_HOME: TEST_HOME, OPS_DIR: `${TEST_HOME}/ops` }));
vi.mock("../../backup-exclusion", () => ({ excludeFromBackups: vi.fn(async () => {}) }));
vi.mock("../../spawn", async () => {
	const { createSpawnMock } = await import("../../__tests__/git-test-helpers");
	return createSpawnMock();
});
const board = vi.hoisted(() => new Map<string, unknown>());
vi.mock("../../data", () => ({
	getTask: vi.fn(async (_p: unknown, id: string) => ({ ...(board.get(id) as object) })),
	updateTask: vi.fn(async (_p: unknown, id: string, updates: object, guards?: { ifStatus?: string; ifStatusNot?: string }) => {
		const current = board.get(id) as { status: string };
		if ((guards?.ifStatus && current.status !== guards.ifStatus) || (guards?.ifStatusNot && current.status === guards.ifStatusNot)) return { ...current };
		const next = { ...current, ...updates };
		board.set(id, next);
		return { ...next };
	}),
	updateTaskWith: vi.fn(async (_p: unknown, id: string, mutator: (task: object) => Promise<{ updates: object; result: unknown }> | { updates: object; result: unknown }) => {
		const current = { ...(board.get(id) as object) };
		const { updates, result } = await mutator(current);
		if (Object.keys(updates).length > 0) board.set(id, { ...current, ...updates });
		return { task: { ...(board.get(id) as object) }, result };
	}),
	deleteTask: vi.fn(),
}));
vi.mock("../../port-pool", () => ({ releasePorts: vi.fn(), getPortAssignments: vi.fn(() => []) }));
vi.mock("../../preparation-runtime", () => ({
	assertTaskPreparationActive: vi.fn(),
	markTaskPreparationCancelled: vi.fn(() => ({ pids: [], settled: Promise.resolve(), trackedProcessesExited: Promise.resolve(), reentrant: false })),
	markCurrentPreparationTree: vi.fn(),
	reportCurrentPreparationStage: vi.fn(async () => undefined),
	withTaskPreparationRunId: vi.fn(async (_id: string, _label: string, _runId: string, fn: () => Promise<unknown>) => fn()),
}));
vi.mock("../../agent-launch-availability", () => ({ assertLaunchAgentsInstalled: vi.fn(async () => undefined) }));
vi.mock("../../agent-graceful-exit", () => ({ requestGracefulAgentExit: vi.fn(async () => ({ kind: "skipped" })) }));
vi.mock("../../pty-server", () => ({ destroySession: vi.fn(), destroyNativeTaskSession: vi.fn(async () => undefined) }));
vi.mock("../../worktree-reaper", () => ({ reapWorktreeProcesses: vi.fn(async () => undefined) }));
vi.mock("../../worktree-trust", () => ({ forgetWorktreeTrust: vi.fn(async () => undefined) }));
vi.mock("../../settings", () => ({ loadSettings: vi.fn(async () => ({})), loadSettingsSync: vi.fn(() => ({})) }));
vi.mock("../../shell-env", () => ({ getUserShell: vi.fn(() => "/bin/zsh") }));
vi.mock("../../temp-paths", () => ({ DEV3_TEMP_ROOT: "/tmp", dev3TaskTempPath: vi.fn(() => "/tmp/dev3-retry-route-task"), dev3TempPath: vi.fn((name: string) => `/tmp/${name}`) }));
const clonePaths = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("../../cow-clone", () => ({ clonePaths }));
vi.mock("../../tmux", () => ({
	DEFAULT_TMUX_SOCKET: "dev3",
	activeTmuxConfigPath: vi.fn(() => "/tmp/dev3.tmux.conf"),
	cleanupSessionName: vi.fn((taskId: string) => `dev3-cleanup-${taskId.slice(0, 8)}`),
	tmux: { killSession: vi.fn(async () => undefined), spawnAttachedSession: vi.fn(() => ({ exited: Promise.resolve(0) })), hasSession: vi.fn(async () => false) },
}));
vi.mock("../../rpc-handlers/tmux-pty", () => ({
	cleanupTaskTmuxState: vi.fn(),
	killDevServerSession: vi.fn(async () => undefined),
	launchColumnAgent: vi.fn(async () => undefined),
	launchTaskPty: vi.fn(async () => undefined),
	taskTerminalAlive: vi.fn(async () => false),
}));
// The project's own setup and shared paths, as the repo config resolves them for a worktree.
const SETUP_SENTINEL = "touch SETUP_RAN_SENTINEL";
const sparse = vi.hoisted(() => ({ paths: ["src"] }));
vi.mock("../../rpc-handlers/settings-config", () => ({
	resolveOperationalProjectConfig: vi.fn(async (p: Project) => ({
		...p, setupScript: "touch SETUP_RAN_SENTINEL", clonePaths: [".env"], sparseCheckoutEnabled: true, sparseCheckoutPaths: [...sparse.paths], devScript: "", portCount: 0, cleanupScript: "",
	})),
}));
const pushMessage = vi.hoisted(() => vi.fn());
const runDev3Setup = vi.hoisted(() => vi.fn(async () => null));
vi.mock("../dev3-setup", () => ({ runDev3Setup }));
const queueHarnessLaunchPrompt = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("../../harness-launch-prompt", () => ({ queueHarnessLaunchPrompt }));
vi.mock("../../rpc-handlers/shared", () => ({
	buildScriptRunnerCommand: vi.fn((path: string) => `/bin/zsh ${path}`),
	buildGeneratedScriptRunnerCommand: vi.fn((path: string) => `/bin/zsh ${path}`),
	writeLaunchScript: vi.fn(async () => undefined),
	buildTaskLifecycleEnv: vi.fn(() => ({})),
	buildCleanupScriptEnv: vi.fn(() => ({})),
	getPushMessage: vi.fn(() => pushMessage),
	log: { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() },
	notifyWatchedTaskEvent: vi.fn(),
	notifyWatchedTaskStatusChange: vi.fn(),
	pushCliAttention: vi.fn(),
	dropQueuedQuestionsAttention: vi.fn(),
}));

import * as data from "../../data";
import * as pty from "../../pty-server";
import { launchTaskPty, launchColumnAgent } from "../../rpc-handlers/tmux-pty";
import { pushCliAttention } from "../../rpc-handlers/shared";
import { _resetFetchState } from "../../git";
import { isRecoveredLaunch, markRecoveredLaunch, RECOVERED_LAUNCH_NOTE } from "../../recovered-launch";
import { DEV3_AGENT_ID, DEV3_MODE_NEVER_ASK } from "../../../shared/dev3-agent";
import { executeLifecycleEffect, setPreparedPersistTimingForTests } from "../executor";
import { cancelPreparationEvent, forgetLaunchedRun, launchedRun } from "../launched-runs";
import { transition } from "../machine";
import { lifecycleStateFromTask } from "../state";
import { cleanup, createTestRepo, g, type TestRepo } from "../../__tests__/git-test-helpers";

const TASK_ID = "c3c3c3c3-0000-0000-0000-000000000000";
const BRIEF = "Refactor the billing module and open a PR when green";
const RENAMED = "fix/dev3-billing-refactor";
const EDITED = 27;
let repo: TestRepo;

function project(): Project {
	return { id: "p", name: "P", path: repo.local, setupScript: SETUP_SENTINEL, devScript: "", cleanupScript: "", defaultBaseBranch: "main", clonePaths: [".env"], createdAt: "" } as Project;
}
function boardTask(): Task {
	return { ...(board.get(TASK_ID) as Task) };
}

/** The input `spawnVariants` sends for one variant of a To Do card with no source branch. */
function singleVariantStart(runId: string, agent: { agentId: string; configId: string } = { agentId: "builtin-claude", configId: "claude-default" }): LifecycleEvent {
	return {
		type: "moveRequested",
		target: { status: "in-progress", customColumnId: null },
		runId,
		taskPatch: { ...agent, existingBranch: undefined, worktreePath: null, branchName: null, scheduledLaunch: null, preparationError: null },
		preparation: {
			launch: { label: "variant", ...agent, existingBranch: undefined, variantBranchName: undefined },
			awaitCompletion: false,
			publishColumn: true,
		},
	} as LifecycleEvent;
}

type Effect = ReturnType<typeof transition>["effects"][number];

/** Runs one event's effects through the real executor, stopping where an aborting effect fails, as the actor does. */
async function run(state: LifecycleState, event: LifecycleEvent): Promise<{ next: LifecycleState; outcome: LifecycleEvent | null; rejected: boolean; failed?: Effect }> {
	const { next, effects } = transition(state, event);
	let detached: Promise<unknown> | null = null;
	let outcome: LifecycleEvent | null = null;
	const source = boardTask();
	const ctx = {
		project: project(), sourceTask: source, task: source, stateTask: source, nextState: next, event,
		hooks: {
			dispatchFollowUp: vi.fn(async (_p: string, _t: string, followUp: LifecycleEvent) => {
				followUps.push(followUp);
				if (followUp.type !== "preparationStageChanged") outcome = followUp;
				return boardTask();
			}),
			processInline: vi.fn(async () => boardTask()),
			runDetached: vi.fn((work: Promise<unknown>) => { detached = work; }),
			reserveMergePrompt: vi.fn(), setPrPromoted: vi.fn(), setPrSignalKey: vi.fn(), clearMergeThrottle: vi.fn(), clearTaskRuntime: vi.fn(),
		},
	} as unknown as LifecycleExecutionContext;
	let rejected = false;
	for (const declared of effects) {
		if (declared.type === "push") continue;
		if (declared.type === "reject") { rejected = true; break; }
		try {
			await executeLifecycleEffect(declared, ctx);
		} catch {
			if (declared.onError === "continue") continue;
			return { next, outcome, rejected, failed: declared };
		}
	}
	if (detached) await detached;
	return { next, outcome, rejected };
}

const state = () => lifecycleStateFromTask(project(), boardTask());
/** Every event the executor handed back to the actor, a delayed resave included. */
const followUps: LifecycleEvent[] = [];

/** The interrupted first run: its agent renamed the branch, edited 27 tracked files and left an untracked one. */
function agentWorked(wt: string): string {
	g(`git branch -m ${RENAMED}`, wt);
	for (let i = 0; i < EDITED; i++) writeFileSync(join(wt, `module-${i}.ts`), `export const v${i} = 1;\n`);
	g("git add . && git commit -q -m 'scaffold modules'", wt);
	for (let i = 0; i < EDITED; i++) writeFileSync(join(wt, `module-${i}.ts`), `export const v${i} = 2; // agent edit\n`);
	writeFileSync(join(wt, "agent-notes.md"), "untracked notes\n");
	return g("git status --porcelain --untracked-files=all", wt);
}

function launches() {
	return vi.mocked(launchTaskPty).mock.calls.map(([, task, worktreePath, , , runSetup]) => ({ description: task.description, worktreePath, runSetup }));
}

beforeEach(() => {
	_resetFetchState();
	repo = createTestRepo();
	board.clear();
	sparse.paths = ["src"];
	board.set(TASK_ID, {
		id: TASK_ID, seq: 1, projectId: "p", title: "Billing refactor", description: BRIEF, status: "todo", baseBranch: "main",
		worktreePath: null, branchName: null, groupId: null, variantIndex: null, agentId: null, configId: null, createdAt: "", updatedAt: "",
	});
});
afterEach(() => {
	forgetLaunchedRun(TASK_ID);
	markRecoveredLaunch(TASK_ID, false);
	setPreparedPersistTimingForTests(null);
	cleanup(repo);
	vi.clearAllMocks();
});

describe("a single-variant start over the folder a Cancel kept", () => {
	it("takes it back once, with every edit, no setup and no second delivery of the brief; a repeated Cancel and retry do it again", async () => {
		// 1. The original start, then the Cancel that left the card in To Do with its folder kept.
		const first = await run(state(), singleVariantStart("run-1"));
		expect(first.outcome).toMatchObject({ type: "preparationSucceeded", branchName: "dev3/task-c3c3c3c3" });
		const wt = (first.outcome as { worktreePath: string }).worktreePath;
		expect(launches()).toEqual([{ description: BRIEF, worktreePath: wt, runSetup: true }]);
		const kept = agentWorked(wt);
		await run(state(), { type: "preparationCancelled", runId: "run-1" });
		expect(boardTask()).toMatchObject({ status: "todo", worktreePath: null, branchName: null });
		expect(g("git status --porcelain --untracked-files=all", wt)).toBe(kept);
		expect(clonePaths).toHaveBeenCalledTimes(1);
		const sparseBefore = g("git sparse-checkout list", wt);
		// A retry that re-applied sparse checkout would now narrow the folder to this path.
		sparse.paths = ["docs"];

		// 2. The retry: the same folder, one launch, the recovery note instead of the brief, no setup.
		const retry = await run(state(), singleVariantStart("run-2"));
		expect(retry.rejected).toBe(false);
		expect(retry.outcome).toMatchObject({ type: "preparationSucceeded", worktreePath: wt, branchName: RENAMED });
		expect(launches()).toHaveLength(2);
		expect(launches()[1]).toEqual({ description: RECOVERED_LAUNCH_NOTE, worktreePath: wt, runSetup: false });
		expect(RECOVERED_LAUNCH_NOTE).not.toContain(BRIEF);
		expect(RECOVERED_LAUNCH_NOTE).not.toContain(RENAMED);
		expect(isRecoveredLaunch(TASK_ID)).toBe(true);
		expect(g("git status --porcelain --untracked-files=all", wt)).toBe(kept);
		expect(readFileSync(join(wt, "agent-notes.md"), "utf8")).toBe("untracked notes\n");
		expect(existsSync(join(wt, "SETUP_RAN_SENTINEL"))).toBe(false);
		expect(clonePaths).toHaveBeenCalledTimes(1);
		expect(g("git sparse-checkout list", wt)).toBe(sparseBefore);

		// 3. The card still says Preparing, so the user cancels again; the late success of that run changes nothing.
		await run(state(), { type: "preparationCancelled", runId: "run-2" });
		expect(boardTask()).toMatchObject({ status: "todo", worktreePath: null, branchName: null });
		const late = transition(state(), retry.outcome!);
		expect(late.effects).toEqual([]);
		expect(g("git status --porcelain --untracked-files=all", wt)).toBe(kept);

		// 4. The second retry takes it back again, and its success starts nothing more.
		const again = await run(state(), singleVariantStart("run-3"));
		expect(again.outcome).toMatchObject({ type: "preparationSucceeded", worktreePath: wt, branchName: RENAMED });
		await run(state(), again.outcome!);
		expect(boardTask()).toMatchObject({ status: "in-progress", worktreePath: wt, branchName: RENAMED });
		expect(launches()).toHaveLength(3);
		expect(launches()[2]).toEqual({ description: RECOVERED_LAUNCH_NOTE, worktreePath: wt, runSetup: false });
		expect(vi.mocked(launchColumnAgent).mock.calls.length).toBeLessThanOrEqual(1);
		expect(g("git status --porcelain --untracked-files=all", wt)).toBe(kept);
		expect(existsSync(join(wt, "SETUP_RAN_SENTINEL"))).toBe(false);
	});
});

describe("Cancel preparation once the agent's session is confirmed", () => {
	it("before the start is even saved, while the launch still runs its post-session steps: saves it, never stops the agent", async () => {
		let releaseTail: () => void = () => {};
		let confirmSession: () => void = () => {};
		const sessionConfirmed = new Promise<void>((resolve) => { confirmSession = resolve; });
		vi.mocked(launchTaskPty).mockImplementationOnce(async (_p, _t, _w, _a, _c, _s, _r, opts) => {
			// The real launch calls this once the session exists and the launch is committed, before the bounded tail.
			(opts as { onAgentStarted?: () => void } | undefined)?.onAgentStarted?.();
			confirmSession();
			await new Promise<void>((resolve) => { releaseTail = resolve; });
			return undefined;
		});
		const starting = run(state(), singleVariantStart("run-1"));
		// Real git prepares the worktree first, which takes over a second on a slow runner: no time box but the test's own.
		await Promise.race([sessionConfirmed, starting.then(() => { throw new Error("the start ended without a confirmed session"); })]);
		expect(boardTask()).toMatchObject({ status: "in-progress", preparing: true });

		// Exactly what the Cancel preparation RPC dispatches for this card.
		await run(state(), cancelPreparationEvent(TASK_ID, "run-1"));

		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(boardTask()).toMatchObject({ status: "in-progress", preparing: false, branchName: "dev3/task-c3c3c3c3" });
		expect(state().runtime.phase).toBe("running");

		releaseTail();
		const started = await starting;
		expect(transition(state(), started.outcome!).effects).toEqual([]);
		expect(launchTaskPty).toHaveBeenCalledTimes(1);
		expect(pty.destroySession).not.toHaveBeenCalled();
	});
});

describe("saving a task whose agent already started", () => {
	const SUCCEEDED = {
		type: "preparationSucceeded", runId: "run-a", worktreePath: "/kept/wt", branchName: RENAMED,
		origin: { status: "todo", customColumnId: null }, target: { status: "in-progress", customColumnId: null }, mode: "activation", columnReserved: true,
	} as const;
	/** Run A launched its agent: the card is stored preparing A, the executor noted the launch. */
	async function launchedA(): Promise<void> {
		board.set(TASK_ID, { ...boardTask(), status: "in-progress", preparing: true, runtimeState: { runtime: "preparing", stage: "launching-pty", runId: "run-a" } });
		const { noteLaunchedRun } = await import("../launched-runs");
		noteLaunchedRun(TASK_ID, SUCCEEDED);
	}
	const lockedWrite = () => vi.mocked(data.updateTaskWith).getMockImplementation()!;
	const failingWrite = () => Promise.reject(new Error("lock timeout"));
	beforeEach(() => setPreparedPersistTimingForTests({ delays: [0, 0, 0], timeoutMs: 30, resaveDelayMs: 0 }));
	afterEach(() => forgetLaunchedRun(TASK_ID));

	it("a write that stalls past its time box is retried, and the card leaves Preparing", async () => {
		await launchedA();
		const write = lockedWrite();
		vi.mocked(data.updateTaskWith).mockImplementationOnce(() => new Promise(() => {})).mockImplementationOnce(write);

		const result = await run(state(), SUCCEEDED);

		expect(result.failed).toBeUndefined();
		expect(boardTask()).toMatchObject({ status: "in-progress", preparing: false, worktreePath: "/kept/wt", branchName: RENAMED });
		expect(state().runtime.phase).toBe("running");
		expect(launchedRun(TASK_ID, "run-a")).toBeUndefined();
	});

	it("while the save keeps failing the agent stays up and openable, Cancel has a run to save, and a recovered store ends Preparing without a second agent", async () => {
		await launchedA();
		vi.mocked(data.updateTaskWith).mockImplementationOnce(failingWrite).mockImplementationOnce(failingWrite).mockImplementationOnce(failingWrite);

		const result = await run(state(), SUCCEEDED);
		expect(result.failed).toMatchObject({ type: "persistColumn", compensatingEvent: { type: "preparedPersistFailed" } });
		// After the first failed attempt the card is shown as it will be saved: running, its terminal openable.
		expect(pushMessage).toHaveBeenCalledWith("taskUpdated", expect.objectContaining({ task: expect.objectContaining({ id: TASK_ID, preparing: false, worktreePath: "/kept/wt" }) }));
		// What the Cancel handler checks: this run is still on record, so it saves instead of cancelling.
		expect(launchedRun(TASK_ID, "run-a")).toBeDefined();

		// The actor dispatches the compensation against the stored card; the pause is zero here.
		await run(state(), result.failed!.compensatingEvent!);
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
		expect(pushCliAttention).toHaveBeenCalledWith(expect.objectContaining({ taskId: TASK_ID, reason: expect.stringContaining("Cancel preparation will not stop the agent") }));
		await vi.waitFor(() => expect(followUps).toContainEqual(SUCCEEDED));
		expect(boardTask()).toMatchObject({ status: "in-progress", preparing: true });

		// The store works again: the recorded success lands once, and nothing launches or stops.
		await run(state(), SUCCEEDED);
		expect(boardTask()).toMatchObject({ status: "in-progress", preparing: false, worktreePath: "/kept/wt", branchName: RENAMED });
		expect(state().runtime.phase).toBe("running");
		expect(launchedRun(TASK_ID, "run-a")).toBeUndefined();
		expect(launchTaskPty).not.toHaveBeenCalled();
		expect(pty.destroySession).not.toHaveBeenCalled();
		expect(pushCliAttention).toHaveBeenCalledTimes(1);
		// A second copy of the success, say from a Cancel click meanwhile, finds nothing left to do.
		expect(transition(state(), SUCCEEDED).effects).toEqual([]);
	});

	const LATER_CARDS: Array<[string, Record<string, unknown>]> = [
		["preparing run B", { status: "in-progress", preparing: true, worktreePath: null, branchName: null, runtimeState: { runtime: "preparing", stage: "creating-worktree", runId: "run-b" } }],
		["running run B", { status: "in-progress", preparing: false, worktreePath: "/kept/wt", branchName: "fix/dev3-run-b", runtimeState: { runtime: "running" } }],
	];

	it.each(LATER_CARDS)("A's late save, its compensation and its resave change nothing on a card now %s", async (_label, cardB) => {
		await launchedA();
		const write = lockedWrite();
		let land: () => void = () => {};
		let landed: Promise<unknown> = Promise.resolve();
		vi.mocked(data.updateTaskWith)
			.mockImplementationOnce((...args) => new Promise((resolve) => { land = () => { landed = write(...args); resolve(landed as never); }; }))
			.mockImplementationOnce(failingWrite)
			.mockImplementationOnce(failingWrite);
		const result = await run(state(), SUCCEEDED);

		// An explicit stop retires A (its teardown forgets the launch), then B starts on the same card.
		forgetLaunchedRun(TASK_ID);
		board.set(TASK_ID, { ...boardTask(), ...cardB });
		const b = boardTask();
		pushMessage.mockClear();
		vi.mocked(pushCliAttention).mockClear();

		land();
		await landed;
		followUps.length = 0;
		await run(state(), result.failed!.compensatingEvent!);
		await new Promise((resolve) => setTimeout(resolve, 20));
		const resaved = transition(state(), SUCCEEDED);

		expect(boardTask()).toEqual(b);
		expect(followUps).toEqual([]);
		expect(resaved.effects).toEqual([]);
		expect(pushCliAttention).not.toHaveBeenCalled();
		expect(pushMessage).not.toHaveBeenCalled();
		expect(launchedRun(TASK_ID, "run-b")).toBeUndefined(); // B's Cancel stays an ordinary cancel
		expect(pty.destroySession).not.toHaveBeenCalled();
	});
});

describe("a dev3 Agent start over a taken-back folder", () => {
	it("runs the project setup on the first start and not when the Cancel's folder is taken back", async () => {
		const dev3Start = (runId: string) => singleVariantStart(runId, { agentId: DEV3_AGENT_ID, configId: DEV3_MODE_NEVER_ASK });
		const first = await run(state(), dev3Start("run-1"));
		const wt = (first.outcome as { worktreePath: string }).worktreePath;
		expect(runDev3Setup).toHaveBeenCalledTimes(1);
		agentWorked(wt);
		await run(state(), { type: "preparationCancelled", runId: "run-1" });

		const retry = await run(state(), dev3Start("run-2"));
		expect(retry.outcome).toMatchObject({ type: "preparationSucceeded", worktreePath: wt, branchName: RENAMED });
		expect(runDev3Setup).toHaveBeenCalledTimes(1);
	});

	it("queues the recovery note as its first prompt, never the brief", async () => {
		board.set(TASK_ID, { ...boardTask(), agentId: DEV3_AGENT_ID, status: "in-progress" });
		const ctx = { project: project(), sourceTask: boardTask(), task: boardTask(), stateTask: boardTask(), hooks: {} } as unknown as LifecycleExecutionContext;
		markRecoveredLaunch(TASK_ID, true);
		try {
			await executeLifecycleEffect({ type: "queueLaunchPrompt", runId: "run-r", withDescription: true, onError: "continue" } as never, ctx);
		} finally {
			markRecoveredLaunch(TASK_ID, false);
		}
		expect(queueHarnessLaunchPrompt).toHaveBeenCalledTimes(1);
		expect(queueHarnessLaunchPrompt).toHaveBeenCalledWith(expect.objectContaining({ description: RECOVERED_LAUNCH_NOTE }), { runId: "run-r", withDescription: true });

		await executeLifecycleEffect({ type: "queueLaunchPrompt", runId: "run-r", withDescription: true, onError: "continue" } as never, ctx);
		expect(queueHarnessLaunchPrompt).toHaveBeenLastCalledWith(expect.objectContaining({ description: BRIEF }), { runId: "run-r", withDescription: true });
	});
});
