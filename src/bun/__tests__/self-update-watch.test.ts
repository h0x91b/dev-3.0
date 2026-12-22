/**
 * The watch's STATE MACHINE, which is where the pure quiet-window reducer cannot
 * help: what counts as a failed attempt, what a dead feed is allowed to erase, and
 * whether a push nobody received counts as announced.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanResult } from "../self-update";
import type { UpdatePlan } from "../../shared/self-update";

vi.mock("../self-update", () => ({
	buildPlan: vi.fn(),
	chooseRestartStrategy: vi.fn(() => "helper"),
	runSelfUpdate: vi.fn(),
	stageUpdate: vi.fn(),
}));
vi.mock("../settings", () => ({
	loadSettings: vi.fn(async () => ({ updateChannel: "stable", remoteSilentUpdate: true })),
}));
vi.mock("../remote-state", () => ({
	readRemoteState: vi.fn(() => null),
	recordUpdateFailure: vi.fn(),
}));
vi.mock("../data", () => ({
	loadProjects: vi.fn(async () => []),
	loadVirtualProjects: vi.fn(async () => []),
	loadTasks: vi.fn(async () => []),
}));
vi.mock("../pty-server", () => ({
	getActiveSessionIds: vi.fn(() => []),
	tmuxSessionExists: vi.fn(async () => true),
}));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: vi.fn(() => "tmux") }));
vi.mock("../native-task-panes", () => ({ nativeTaskPanesAlive: vi.fn(async () => false) }));
vi.mock("../remote-access-server", () => ({ getConnectedClientCount: vi.fn(() => 0) }));
// The probe asks the tmux SERVER, not this process's session map, so every tick
// reaches the client — real spawns here would hang the suite under fake timers.
vi.mock("../tmux", () => ({
	tmux: { listPanes: vi.fn(async () => [] as Array<{ windowActivity: number }>) },
	DEFAULT_TMUX_SOCKET: "dev3",
	isTmuxError: (err: unknown) => err instanceof Error && err.name === "TmuxError",
}));

import { buildPlan, chooseRestartStrategy, runSelfUpdate, stageUpdate } from "../self-update";
import { loadProjects, loadTasks } from "../data";
import { nativeTaskPanesAlive } from "../native-task-panes";
import { tmux } from "../tmux";
import { readRemoteState, recordUpdateFailure } from "../remote-state";
import { getConnectedClientCount } from "../remote-access-server";
import { loadSettings } from "../settings";
import { taskTerminalBackendIdentity } from "../task-terminal-backend";
import { getActiveSessionIds, tmuxSessionExists } from "../pty-server";
import { checkOnce, _resetWatchState } from "../self-update-watch";
import { restartGate } from "../restart-gate";
import { QUIET_HOLD_MS } from "../../shared/self-update";

const mockBuildPlan = vi.mocked(buildPlan);
const mockRun = vi.mocked(runSelfUpdate);
const mockStage = vi.mocked(stageUpdate);
const mockRestartStrategy = vi.mocked(chooseRestartStrategy);
const mockReadState = vi.mocked(readRemoteState);
const mockRecordFailure = vi.mocked(recordUpdateFailure);
const mockClients = vi.mocked(getConnectedClientCount);
const mockSettings = vi.mocked(loadSettings);
const mockProjects = vi.mocked(loadProjects);
const mockTasks = vi.mocked(loadTasks);
const mockListPanes = vi.mocked(tmux.listPanes);
const mockTaskBackend = vi.mocked(taskTerminalBackendIdentity);
const mockNativeAlive = vi.mocked(nativeTaskPanesAlive);
const mockTmuxSessionExists = vi.mocked(tmuxSessionExists);

const TARBALL: UpdatePlan = { kind: "tarball", version: "1.46.0", url: "https://example.invalid/x.tar.gz" };

function planResult(plan: UpdatePlan, checkError?: string): PlanResult {
	return {
		install: "tarball",
		plan,
		runningVersion: "1.45.0",
		summary: "summary",
		...(checkError ? { checkError } : {}),
	};
}

/**
 * Two ticks with the quiet hold served in between — one tick can never apply,
 * because the first quiet moment only STARTS the 10-minute clock.
 */
async function tickPastTheHold(push: () => void = vi.fn()): Promise<void> {
	await checkOnce(push);
	vi.setSystemTime(Date.now() + QUIET_HOLD_MS + 1_000);
	await checkOnce(push);
}

beforeEach(() => {
	vi.clearAllMocks();
	vi.useFakeTimers();
	vi.setSystemTime(new Date("2026-08-21T12:00:00Z"));
	_resetWatchState();
	restartGate.resetForTests();
	mockSettings.mockResolvedValue({ updateChannel: "stable", remoteSilentUpdate: true } as never);
	mockReadState.mockReturnValue(null);
	mockClients.mockReturnValue(0);
	mockStage.mockResolvedValue({ ok: true, staged: { plan: TARBALL } });
	mockRun.mockResolvedValue({ ok: true, restarting: true, message: "restarting" });
	mockProjects.mockResolvedValue([{ id: "project" }] as never);
	mockTasks.mockResolvedValue([]);
	mockListPanes.mockResolvedValue([]);
	mockRestartStrategy.mockReturnValue("helper");
	mockTaskBackend.mockReturnValue("tmux");
	mockNativeAlive.mockResolvedValue(false);
	mockTmuxSessionExists.mockResolvedValue(true);
});

afterEach(() => {
	vi.useRealTimers();
});

describe("dev3 Agent work", () => {
	it("holds the silent update until the last dev3 Agent turn ends, then applies it once by itself", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		const turn = restartGate.admit("harness:p1:t1")!;
		await tickPastTheHold();
		expect(mockRun).not.toHaveBeenCalled();
		expect(restartGate.state()).toMatchObject({ phase: "waiting", source: "update-silent", working: 1 });
		// Later polls join the waiting restart; none starts a second one.
		await checkOnce(vi.fn());
		turn.release();
		await vi.waitFor(() => expect(mockRun).toHaveBeenCalledOnce());
		expect(mockRun).toHaveBeenCalledWith({ channel: "stable", restart: true, silent: true });
	});

	it("still counts a failure of the update it applied after the wait", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRun.mockResolvedValue({ ok: false, restarting: false, message: "tar extract failed" });
		const turn = restartGate.admit("harness:p1:t1")!;
		await tickPastTheHold();
		turn.release();
		await vi.waitFor(() => expect(mockRecordFailure).toHaveBeenCalledWith("1.46.0", "tar extract failed"));
		expect(restartGate.isSealed()).toBe(false);
	});
});

describe("a failed update CHECK", () => {
	// buildPlan turns a network error into a refusal. Lumping that in with "this
	// install can never update" cleared the pending clock, which then reset the
	// backoff, the give-up and the 72h ceiling — so a flaky uplink made every guard
	// unreachable.
	it("does not erase a pending version or its failure count", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRun.mockResolvedValue({ ok: false, restarting: false, message: "tar extract failed" });
		await tickPastTheHold();
		expect(mockRecordFailure).toHaveBeenCalledWith("1.46.0", "tar extract failed");

		mockBuildPlan.mockResolvedValueOnce(
			planResult({ kind: "refused", reason: "Update check failed: ETIMEDOUT" }, "ETIMEDOUT"),
		);
		await checkOnce(vi.fn());

		// A later tick must still be inside the backoff — proof the counter survived
		// the blip instead of being reset to zero by it.
		mockRun.mockClear();
		await tickPastTheHold();
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("does not attempt anything on the blip tick itself", async () => {
		mockBuildPlan.mockResolvedValue(
			planResult({ kind: "refused", reason: "Update check failed: ETIMEDOUT" }, "ETIMEDOUT"),
		);
		await checkOnce(vi.fn());
		expect(mockRun).not.toHaveBeenCalled();
		expect(mockStage).not.toHaveBeenCalled();
	});
});

describe("what counts as a failed attempt", () => {
	it("does NOT count a refusal — nothing was attempted", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRun.mockResolvedValue({ ok: false, refused: true, restarting: false, message: "no supervisor" });

		await tickPastTheHold();
		vi.setSystemTime(Date.now() + QUIET_HOLD_MS + 1_000);
		await checkOnce(vi.fn());

		expect(mockRecordFailure).not.toHaveBeenCalled();
		// Still trying after a refusal: it must not spend the budget or start a backoff.
		expect(mockRun).toHaveBeenCalledTimes(2);
	});

	it("counts a real stage/apply failure and persists it", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRun.mockResolvedValue({ ok: false, restarting: false, message: "HTTP 404" });

		await tickPastTheHold();

		expect(mockRecordFailure).toHaveBeenCalledWith("1.46.0", "HTTP 404");
	});

	// The rollback case: the counter is on disk because the process that held it in
	// memory is gone.
	it("honours a failure count recorded by a previous process", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockReadState.mockReturnValue({
			pid: 1,
			port: 1,
			socketPath: "/tmp/s",
			tunnelRequested: false,
			staticCode: null,
			logFile: null,
			startedAt: "",
			version: "",
			updateAttempts: { version: "1.46.0", failures: 5, lastFailureMs: Date.now() },
		});

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
	});

	it("ignores a count left behind for a different version", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockReadState.mockReturnValue({
			pid: 1,
			port: 1,
			socketPath: "/tmp/s",
			tunnelRequested: false,
			staticCode: null,
			logFile: null,
			startedAt: "",
			version: "",
			updateAttempts: { version: "1.40.0", failures: 5, lastFailureMs: Date.now() },
		});

		await tickPastTheHold();

		expect(mockRun).toHaveBeenCalled();
	});
});

describe("announcing the plaque", () => {
	// A headless box normally has zero clients, and a push with no audience is
	// dropped — but the version was marked announced anyway, so the plaque never
	// appeared again for the life of the process.
	it("does not burn the announcement when nobody is connected", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockSettings.mockResolvedValue({ updateChannel: "stable", remoteSilentUpdate: false } as never);

		const push = vi.fn();
		await checkOnce(push);
		expect(push).not.toHaveBeenCalled();

		mockClients.mockReturnValue(1);
		await checkOnce(push);
		expect(push).toHaveBeenCalledWith("updateAvailable", { version: "1.46.0" });
	});

	it("announces a version only once to a connected browser", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockSettings.mockResolvedValue({ updateChannel: "stable", remoteSilentUpdate: false } as never);
		mockClients.mockReturnValue(2);

		const push = vi.fn();
		await checkOnce(push);
		await checkOnce(push);

		expect(push).toHaveBeenCalledTimes(1);
	});
});

describe("pre-staging", () => {
	// The Restart button runs the whole update inside one RPC call the renderer
	// abandons after 120 s. Without a warm tree it toasts a failure for an update
	// that then succeeds.
	it("fetches the release before anyone can press Restart, even with silent updates off", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockSettings.mockResolvedValue({ updateChannel: "stable", remoteSilentUpdate: false } as never);

		await checkOnce(vi.fn());

		expect(mockStage).toHaveBeenCalledWith(TARBALL);
		expect(mockRun).not.toHaveBeenCalled();
	});

	it("stages a given version once, not on every tick", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockSettings.mockResolvedValue({ updateChannel: "stable", remoteSilentUpdate: false } as never);

		await checkOnce(vi.fn());
		await checkOnce(vi.fn());

		expect(mockStage).toHaveBeenCalledTimes(1);
	});

	it("carries on when pre-staging fails — the real attempt reports it", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockStage.mockResolvedValue({ ok: false, error: "HTTP 404" });

		await tickPastTheHold();

		expect(mockRun).toHaveBeenCalled();
	});

	// A pre-stage that always fails memoises nothing, so an ungated one re-downloaded
	// the whole release every 30 minutes forever — the exact runaway the backoff exists
	// to prevent, on the one path that skipped it.
	it("backs off after a failed pre-stage instead of re-fetching every tick", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockSettings.mockResolvedValue({ updateChannel: "stable", remoteSilentUpdate: false } as never);
		mockStage.mockResolvedValue({ ok: false, error: "HTTP 404" });

		await checkOnce(vi.fn());
		expect(mockStage).toHaveBeenCalledTimes(1);

		vi.setSystemTime(Date.now() + 29 * 60_000);
		await checkOnce(vi.fn());
		expect(mockStage).toHaveBeenCalledTimes(1);

		// Past the first backoff window it tries once more, and only once more.
		vi.setSystemTime(Date.now() + 2 * 60_000);
		await checkOnce(vi.fn());
		expect(mockStage).toHaveBeenCalledTimes(2);
	});

	it("does not pre-stage a version it has already given up on", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockReadState.mockReturnValue({
			pid: 1,
			port: 1,
			socketPath: "/tmp/s",
			tunnelRequested: false,
			staticCode: null,
			logFile: null,
			startedAt: "",
			version: "",
			updateAttempts: { version: "1.46.0", failures: 5, lastFailureMs: Date.now() },
		});

		await checkOnce(vi.fn());

		expect(mockStage).not.toHaveBeenCalled();
	});
});

describe("running agents", () => {
	const runningTask = {
		id: "task-running",
		status: "in-progress",
		worktreePath: "/tmp/task-running",
	};

	it("allows a helper restart because the terminal processes survive it", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockTasks.mockResolvedValue([runningTask] as never);

		await tickPastTheHold();

		expect(mockRun).toHaveBeenCalled();
	});

	it("blocks a supervisor restart that could tear down the process cgroup", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRestartStrategy.mockReturnValue("supervisor-exit");
		mockTasks.mockResolvedValue([runningTask] as never);

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
	});

	it("allows a supervisor restart after rehydration proves the agent is disconnected", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRestartStrategy.mockReturnValue("supervisor-exit");
		mockTasks.mockResolvedValue([{
			...runningTask,
			runtimeState: { runtime: "idle", updatedAt: Date.now() },
		}] as never);

		await tickPastTheHold();

		expect(mockRun).toHaveBeenCalled();
	});

	it("treats a persisted live native session as busy when no output timestamp exists", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockTasks.mockResolvedValue([runningTask] as never);
		mockTaskBackend.mockReturnValue("native");
		mockNativeAlive.mockResolvedValue(true);

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
		expect(mockListPanes).not.toHaveBeenCalled();
	});

	// `runtimeState` is ADDITIVE — a record written by an older build simply has none.
	// Reading that as "an agent is running" let one stale task pin a supervisor-owned
	// box on an old build forever: the gate sits in front of the quiet window, so the
	// 72-hour ceiling never releases it. Unknown is probed, not assumed.
	it("probes the terminal when the task carries no runtime hint, and updates once it answers dead", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRestartStrategy.mockReturnValue("supervisor-exit");
		mockTasks.mockResolvedValue([runningTask] as never);
		mockTmuxSessionExists.mockResolvedValue(false);

		await tickPastTheHold();

		expect(mockTmuxSessionExists).toHaveBeenCalled();
		expect(mockRun).toHaveBeenCalled();
	});

	it("blocks when that probe finds the session still alive", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRestartStrategy.mockReturnValue("supervisor-exit");
		mockTasks.mockResolvedValue([runningTask] as never);
		mockTmuxSessionExists.mockResolvedValue(true);

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
	});

	it("ignores a task that never launched — no worktree, no agent to lose", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRestartStrategy.mockReturnValue("supervisor-exit");
		mockTasks.mockResolvedValue([{ id: "task-idle", status: "in-progress" }] as never);

		await tickPastTheHold();

		expect(mockRun).toHaveBeenCalled();
	});

	// One unreadable `terminalBackend` used to throw out of the whole tick, which the
	// caller only logs — silent updates dead for the life of the process, with no
	// verdict anywhere. It counts as a live agent instead.
	it("survives an unreadable terminal backend instead of throwing the tick away", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockTasks.mockResolvedValue([{
			...runningTask,
			runtimeState: { runtime: "running", updatedAt: Date.now() },
		}] as never);
		mockTaskBackend.mockImplementation(() => { throw new Error("unusable terminalBackend"); });

		await tickPastTheHold();

		// A helper restart ignores the count, so reaching the apply at all is the proof
		// the throw was contained: an escaping one aborts the whole check.
		expect(mockRun).toHaveBeenCalled();
	});

	it("counts a task whose terminal backend cannot be read as a live agent", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRestartStrategy.mockReturnValue("supervisor-exit");
		mockTasks.mockResolvedValue([{
			...runningTask,
			runtimeState: { runtime: "running", updatedAt: Date.now() },
		}] as never);
		mockTaskBackend.mockImplementation(() => { throw new Error("unusable terminalBackend"); });

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
	});

	it("fails closed when native session liveness cannot be inspected", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockTasks.mockResolvedValue([runningTask] as never);
		mockTaskBackend.mockReturnValue("native");
		mockNativeAlive.mockRejectedValue(new Error("native host unavailable"));

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
	});
});

describe("the terminal-quiet probe", () => {
	// `getActiveSessionIds` lists only sessions THIS process attached, and a restart
	// attaches none — so "no sessions" was read as "nothing running" while detached
	// agents printed away.
	it("sees output from a tmux window this process never attached", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockListPanes.mockResolvedValue([{ windowActivity: Math.floor(Date.now() / 1000) }]);

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
	});

	it("treats an unreadable tmux as busy, not as quiet", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockListPanes.mockRejectedValue(new Error("tmux binary not found"));

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
	});

	it("ignores a native session in the session list: liveNativeSession is the authority there", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		vi.mocked(getActiveSessionIds).mockReturnValueOnce([{ taskId: "task-native", tmuxSocket: "" }]);

		await tickPastTheHold();

		expect(mockRun).toHaveBeenCalled();
	});

	it("still applies when tmux answers that no server is running", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		const noServer = new Error("no server running on /tmp/dev3");
		noServer.name = "TmuxError";
		mockListPanes.mockRejectedValue(noServer);

		await tickPastTheHold();

		expect(mockRun).toHaveBeenCalled();
	});
});
