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
import { tmuxSessionExists } from "../pty-server";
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
});

describe("pre-staging", () => {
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

	it("blocks a supervisor restart that could tear down the process cgroup", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRestartStrategy.mockReturnValue("supervisor-exit");
		mockTasks.mockResolvedValue([runningTask] as never);

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
	});

	it("blocks when that probe finds the session still alive", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockRestartStrategy.mockReturnValue("supervisor-exit");
		mockTasks.mockResolvedValue([runningTask] as never);
		mockTmuxSessionExists.mockResolvedValue(true);

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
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
	it("treats an unreadable tmux as busy, not as quiet", async () => {
		mockBuildPlan.mockResolvedValue(planResult(TARBALL));
		mockListPanes.mockRejectedValue(new Error("tmux binary not found"));

		await tickPastTheHold();

		expect(mockRun).not.toHaveBeenCalled();
	});
});
