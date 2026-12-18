/**
 * The dev server on BOTH terminal backends.
 *
 * The regression this guards: a native task used to get a `dev3-dev-<id>` tmux
 * session behind its back (the viewer split failed inside a best-effort catch,
 * so the dev script kept running invisibly). A native start must touch no tmux
 * at all and must open a real auxiliary pane instead.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
	// data
	getProject: vi.fn(),
	getTask: vi.fn(),
	// settings-config
	resolveOperationalProjectConfig: vi.fn(),
	// task-terminal-backend
	taskTerminalBackendIdentity: vi.fn(),
	// task-aux-panes seam
	auxPaneAlive: vi.fn(),
	closeAuxPane: vi.fn(),
	findAuxPane: vi.fn(),
	nativeAuxPaneShellPid: vi.fn(),
	openAuxPane: vi.fn(),
	// port pool / scanner / reaper
	getPortAssignments: vi.fn(() => [] as number[]),
	allocatePorts: vi.fn(),
	buildPortEnv: vi.fn(() => ({})),
	buildNamedPortEnv: vi.fn(() => ({})),
	buildProcessTree: vi.fn(async () => new Map<number, number[]>()),
	collectDescendants: vi.fn((_pid: number, _tree?: Map<number, number[]>) => [] as number[]),
	collectTaskPids: vi.fn(async () => new Set<number>()),
	findPortHolders: vi.fn(async () => []),
	getLsofOutput: vi.fn(async () => ""),
	getPortsForTask: vi.fn(() => []),
	getSessionPanePids: vi.fn(async () => [] as number[]),
	parseLsofOutput: vi.fn(() => []),
	scanTaskPorts: vi.fn(async () => []),
	waitForPortsFree: vi.fn(async () => []),
	clearPortDataForTask: vi.fn(),
	clearDevServerSummaryForTask: vi.fn(),
	schedulePortScanSoon: vi.fn(),
	getPidCwd: vi.fn(async (_pid: number): Promise<string | null> => null),
	terminatePidsVerified: vi.fn(async (_pids: number[], _opts?: unknown) => [] as number[]),
	getResourceUsage: vi.fn(() => undefined),
	writeLaunchScript: vi.fn(async () => {}),
	// tmux singleton — every method the dev-server paths could reach
	tmuxHasSession: vi.fn(async () => false),
	// How a tmux task's live dev servers are enumerated: one session per server.
	tmuxListSessions: vi.fn(async () => [] as Array<{ name: string }>),
	tmuxNewSessionDetached: vi.fn(async () => ({ stdout: "", stderr: "" })),
	tmuxSplitWindow: vi.fn(async () => ({ paneId: "%7", stdout: "", stderr: "" })),
	tmuxKillSession: vi.fn(async () => {}),
	tmuxKillPane: vi.fn(async () => {}),
	tmuxSelectPane: vi.fn(async () => {}),
	tmuxSetOption: vi.fn(async () => {}),
	tmuxListPanes: vi.fn(async () => []),
	tmuxBinaryPath: vi.fn(() => "/opt/homebrew/bin/tmux"),
	// main-half-layout: the window the viewer split is told about, and the re-cut after a close
	layoutWindow: { mainAlive: true, managed: false, deferred: false, appendTarget: null as string | null, mainWindowActive: true, others: [], size: null, native: null },
	withMainHalfLayout: vi.fn(),
	reapplyMainHalfLayout: vi.fn(),
}));

vi.mock("../../task-workspace-guard", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../task-workspace-guard")>()),
	// Fixture worktree paths do not exist on disk; the guard has its own tests.
	assertTaskWorkspacePresent: (_project: unknown, path: string | null | undefined) => path ?? "",
	worktreeAccessState: () => "present",
}));
vi.mock("../../data", () => ({ getProject: mocks.getProject, getTask: mocks.getTask }));
vi.mock("../settings-config", () => ({ resolveOperationalProjectConfig: mocks.resolveOperationalProjectConfig }));
vi.mock("../../main-half-layout", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../main-half-layout")>()),
	withMainHalfLayout: mocks.withMainHalfLayout,
	reapplyMainHalfLayout: mocks.reapplyMainHalfLayout,
}));
vi.mock("../../task-terminal-backend", () => ({ taskTerminalBackendIdentity: mocks.taskTerminalBackendIdentity }));

vi.mock("../../task-aux-panes", () => ({
	auxPaneAlive: mocks.auxPaneAlive,
	auxPaneTitle: (purpose: string) => (purpose === "devServer" ? "Dev Server" : "Git"),
	closeAuxPane: mocks.closeAuxPane,
	findAuxPane: mocks.findAuxPane,
	nativeAuxPaneShellPid: mocks.nativeAuxPaneShellPid,
	openAuxPane: mocks.openAuxPane,
}));

vi.mock("../../port-pool", () => ({
	getPortAssignments: mocks.getPortAssignments,
	allocatePorts: mocks.allocatePorts,
	buildPortEnv: mocks.buildPortEnv,
	buildNamedPortEnv: mocks.buildNamedPortEnv,
}));

vi.mock("../../port-scanner", () => ({
	buildProcessTree: mocks.buildProcessTree,
	clearPortDataForTask: mocks.clearPortDataForTask,
	clearDevServerSummaryForTask: mocks.clearDevServerSummaryForTask,
	schedulePortScanSoon: mocks.schedulePortScanSoon,
	collectDescendants: mocks.collectDescendants,
	collectTaskPids: mocks.collectTaskPids,
	findPortHolders: mocks.findPortHolders,
	getLsofOutput: mocks.getLsofOutput,
	getPortsForTask: mocks.getPortsForTask,
	getSessionPanePids: mocks.getSessionPanePids,
	parseLsofOutput: mocks.parseLsofOutput,
	scanTaskPorts: mocks.scanTaskPorts,
	waitForPortsFree: mocks.waitForPortsFree,
}));

vi.mock("../../process-reaper", () => ({ getPidCwd: mocks.getPidCwd, terminatePidsVerified: mocks.terminatePidsVerified }));
vi.mock("../../resource-monitor", () => ({ getResourceUsage: mocks.getResourceUsage }));

vi.mock("../../pty-server", () => ({}));
vi.mock("../../agents", () => ({}));
vi.mock("../../repo-config", () => ({}));
vi.mock("../../settings", () => ({ loadSettings: vi.fn(), recordFavoriteUsages: vi.fn() }));
vi.mock("../../shell-env", () => ({ getUserShell: vi.fn(() => "/bin/bash") }));
vi.mock("../../spawn", () => ({ spawn: vi.fn() }));
vi.mock("../../agent-hooks", () => ({ setupAgentHooks: vi.fn() }));
vi.mock("../../agent-transcripts", () => ({ resolveResumableSessionIds: vi.fn() }));
vi.mock("../../artifact-template", () => ({ ensureArtifactTemplateEnv: vi.fn() }));
vi.mock("../../agent-prompt", () => ({ markAgentPane: vi.fn() }));
vi.mock("../../native-task-panes", () => ({
	nativeTaskPanesAlive: vi.fn(async () => false),
	// How a native task's live dev servers are enumerated: each pane carries its
	// server's script path in its launch command.
	nativeTaskPaneCommands: vi.fn(async () => []),
}));

const runs = vi.hoisted(() => ({ live: new Map<string, number>() }));
const dev3Runs = vi.hoisted(() => ({
	startDev3Run: vi.fn(async (start: { name: string }) => {
		runs.live.set(start.name, 900);
		return {};
	}),
	stopDev3Run: vi.fn(async (_root: string, _kind: string, name: string) => runs.live.delete(name)),
	dev3RunRunning: vi.fn(async (_root: string, _kind: string, name: string) => runs.live.has(name)),
	dev3RunPid: vi.fn(async (_root: string, _kind: string, name: string) => runs.live.get(name) ?? null),
	listDev3Runs: vi.fn(async () => [...runs.live.keys()].map((name) => ({ kind: "dev-server", name, running: true }))),
}));
vi.mock("../../dev3-task-runs", () => dev3Runs);

vi.mock("../shared-pure", async (importOriginal) => ({
	...(await importOriginal<typeof import("../shared-pure")>()),
	writeLaunchScript: mocks.writeLaunchScript,
}));

vi.mock("../../tmux", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../tmux")>()),
	tmux: {
		hasSession: mocks.tmuxHasSession,
		listSessions: mocks.tmuxListSessions,
		newSessionDetached: mocks.tmuxNewSessionDetached,
		splitWindow: mocks.tmuxSplitWindow,
		killSession: mocks.tmuxKillSession,
		killPane: mocks.tmuxKillPane,
		selectPane: mocks.tmuxSelectPane,
		setOption: mocks.tmuxSetOption,
		listPanes: mocks.tmuxListPanes,
		binaryPath: mocks.tmuxBinaryPath,
	},
}));

import { runDevServer, stopDevServer, restartDevServer, cleanupTaskTmuxState } from "../tmux-pty";

const TASK_ID = "abcdef12-0000-0000-0000-000000000001";
const DEV_SESSION = "dev3-dev-abcdef12";
const TASK_SESSION = "dev3-abcdef12";
const PROJECT = { id: "proj-1", name: "p", path: "/repo" } as any;
const TASK = { id: TASK_ID, title: "Dev server task", branchName: "feat/x", worktreePath: "/repo/wt", tmuxSocket: "dev3" } as any;

/** Every tmux method the mocked singleton exposes — "no tmux at all" asserts on all of them. */
const ALL_TMUX_CALLS = [
	mocks.tmuxHasSession,
	mocks.tmuxListSessions,
	mocks.tmuxNewSessionDetached,
	mocks.tmuxSplitWindow,
	mocks.tmuxKillSession,
	mocks.tmuxKillPane,
	mocks.tmuxSelectPane,
	mocks.tmuxSetOption,
	mocks.tmuxListPanes,
	mocks.tmuxBinaryPath,
];

function useBackend(backend: "native" | "tmux"): void {
	mocks.taskTerminalBackendIdentity.mockReturnValue(backend);
}

/** Track dev-server liveness the way the real backends do: the pane/session IS the server. */
function trackNativeLiveness(paneId = "%42", shellPid = 4242): { alive: () => boolean } {
	let alive = false;
	mocks.auxPaneAlive.mockImplementation(async () => alive);
	mocks.findAuxPane.mockImplementation(async () => (alive ? { backend: "native", paneId } : null));
	mocks.nativeAuxPaneShellPid.mockImplementation(async () => (alive ? shellPid : null));
	mocks.openAuxPane.mockImplementation(async () => {
		alive = true;
		return { backend: "native", paneId };
	});
	mocks.closeAuxPane.mockImplementation(async () => {
		alive = false;
	});
	return { alive: () => alive };
}

beforeEach(() => {
	vi.clearAllMocks();
	cleanupTaskTmuxState(TASK_ID);
	mocks.getProject.mockResolvedValue(PROJECT);
	mocks.getTask.mockResolvedValue(TASK);
	mocks.resolveOperationalProjectConfig.mockResolvedValue({ devScript: "npm run dev", portCount: 0, env: {} });
	mocks.getPortAssignments.mockReturnValue([]);
	mocks.getLsofOutput.mockResolvedValue("");
	mocks.buildProcessTree.mockResolvedValue(new Map());
	mocks.collectDescendants.mockReturnValue([]);
	mocks.terminatePidsVerified.mockResolvedValue([]);
	mocks.waitForPortsFree.mockResolvedValue([]);
	mocks.findPortHolders.mockResolvedValue([]);
	mocks.tmuxHasSession.mockResolvedValue(false);
	mocks.tmuxNewSessionDetached.mockResolvedValue({ stdout: "", stderr: "" });
	mocks.tmuxSplitWindow.mockResolvedValue({ paneId: "%7", stdout: "", stderr: "" });
	Object.assign(mocks.layoutWindow, { managed: false, appendTarget: null, mainWindowActive: true });
	mocks.withMainHalfLayout.mockImplementation(async (_task: unknown, _socket: string, operation: (window: typeof mocks.layoutWindow) => Promise<unknown>) => operation(mocks.layoutWindow));
	mocks.reapplyMainHalfLayout.mockImplementation(async (_task: unknown, _socket: string, leave?: () => Promise<unknown>) => leave?.());
});

describe("runDevServer — native backend", () => {
	it("makes no tmux calls at all", async () => {
		useBackend("native");
		trackNativeLiveness();

		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		for (const call of ALL_TMUX_CALLS) expect(call).not.toHaveBeenCalled();
	});

	it("opens the dev-server pane through the auxiliary-pane seam", async () => {
		useBackend("native");
		trackNativeLiveness();

		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		expect(mocks.openAuxPane).toHaveBeenCalledWith(
			expect.objectContaining({ purpose: "devServer", placement: "right", cwd: "/repo/wt" }),
		);
	});

	it("keeps focus on the agent for a CLI start and moves it to the pane for a UI start", async () => {
		useBackend("native");
		trackNativeLiveness();

		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });
		expect(mocks.openAuxPane.mock.calls[0][0].focusNewPane).toBe(false);

		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id, focus: true });
		expect(mocks.openAuxPane.mock.calls[1][0].focusNewPane).toBe(true);
	});

	it("reports a native status with no tmux session names and the pane as viewer", async () => {
		useBackend("native");
		trackNativeLiveness("%99", 777);

		const status = await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		expect(status).toMatchObject({ backend: "native", running: true, taskSessionName: "" });
		expect(status.servers).toMatchObject([{
			name: "dev",
			isDefault: true,
			running: true,
			devSessionName: "",
			viewerPaneId: "%99",
			panePids: [777],
		}]);
	});
});

describe("runDevServer — tmux backend is unchanged", () => {
	it("creates the dev session and splits the viewer pane, reporting backend tmux", async () => {
		useBackend("tmux");

		const status = await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		expect(mocks.tmuxNewSessionDetached).toHaveBeenCalledWith(
			expect.objectContaining({ sessionName: DEV_SESSION, cwd: "/repo/wt" }),
		);
		expect(mocks.tmuxSplitWindow).toHaveBeenCalledWith(expect.objectContaining({ target: TASK_SESSION }));
		expect(status.backend).toBe("tmux");
		expect(mocks.openAuxPane).not.toHaveBeenCalled();
	});

	it("splits the viewer pane in the background for a CLI start and focuses it for a UI start", async () => {
		useBackend("tmux");

		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });
		expect(mocks.tmuxSplitWindow).toHaveBeenNthCalledWith(1, expect.objectContaining({ focus: false }));

		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id, focus: true });
		expect(mocks.tmuxSplitWindow).toHaveBeenNthCalledWith(2, expect.objectContaining({ focus: true }));
	});
});

describe("the tmux viewer pane and the main-half layout", () => {
	it("opens the viewer inside the layout's queue, after the last pane of a managed window the user is looking at", async () => {
		useBackend("tmux");
		Object.assign(mocks.layoutWindow, { managed: true, appendTarget: "%5" });

		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		expect(mocks.withMainHalfLayout).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "dev3", expect.any(Function));
		expect(mocks.tmuxSplitWindow).toHaveBeenCalledWith(expect.objectContaining({ target: "%5" }));
	});

	it("splits the task session as before when the window is not managed", async () => {
		useBackend("tmux");

		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		expect(mocks.tmuxSplitWindow).toHaveBeenCalledWith(expect.objectContaining({ target: TASK_SESSION }));
	});

	it("closes the viewer inside the re-cut, so the layout is applied once the pane is gone", async () => {
		useBackend("tmux");
		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });
		const order: string[] = [];
		mocks.reapplyMainHalfLayout.mockImplementation(async (_task: unknown, _socket: string, leave?: () => Promise<unknown>) => {
			order.push("recut:start");
			await leave?.();
			order.push("recut:end");
		});
		mocks.tmuxKillPane.mockImplementation(async () => {
			order.push("kill-pane");
		});

		await stopDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		expect(mocks.reapplyMainHalfLayout).toHaveBeenCalledWith(expect.objectContaining({ id: TASK_ID }), "dev3", expect.any(Function));
		expect(mocks.tmuxKillPane).toHaveBeenCalledWith("%7", expect.objectContaining({ socket: "dev3" }));
		expect(order).toEqual(["recut:start", "kill-pane", "recut:end"]);
	});
});

describe("restartDevServer focus", () => {
	it("tmux: the viewer pane is background for a CLI restart and focused for a UI restart", async () => {
		useBackend("tmux");

		await restartDevServer({ taskId: TASK_ID, projectId: PROJECT.id });
		expect(mocks.tmuxSplitWindow).toHaveBeenNthCalledWith(1, expect.objectContaining({ focus: false }));

		await restartDevServer({ taskId: TASK_ID, projectId: PROJECT.id, focus: true });
		expect(mocks.tmuxSplitWindow).toHaveBeenNthCalledWith(2, expect.objectContaining({ focus: true }));
	});

	it("native: the pane is background for a CLI restart and focused for a UI restart", async () => {
		useBackend("native");
		trackNativeLiveness();

		await restartDevServer({ taskId: TASK_ID, projectId: PROJECT.id });
		expect(mocks.openAuxPane.mock.calls[0][0].focusNewPane).toBe(false);

		await restartDevServer({ taskId: TASK_ID, projectId: PROJECT.id, focus: true });
		expect(mocks.openAuxPane.mock.calls[1][0].focusNewPane).toBe(true);
	});
});

describe("stopDevServer", () => {
	it("closes the native pane and never kills a tmux session", async () => {
		useBackend("native");
		const liveness = trackNativeLiveness();
		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		await stopDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		// The 4th argument is the stop's correlation id, which has to reach the
		// aux-pane close or the log cannot join request → close → reply (seq 1407).
		// The 5th argument is the server's slot: one pane per declared dev server.
		expect(mocks.closeAuxPane).toHaveBeenCalledWith(TASK, "devServer", "dev3", expect.stringMatching(/^[0-9a-f]{8}$/), "dev");
		expect(mocks.tmuxKillSession).not.toHaveBeenCalled();
		expect(liveness.alive()).toBe(false);
	});

	it("still kills the dev tmux session on the tmux backend", async () => {
		useBackend("tmux");

		await stopDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		expect(mocks.tmuxKillSession).toHaveBeenCalledWith(DEV_SESSION, expect.objectContaining({ socket: "dev3" }));
		expect(mocks.closeAuxPane).not.toHaveBeenCalled();
	});

	it("reaps the native pane's shell pid and its descendants", async () => {
		useBackend("native");
		trackNativeLiveness("%42", 555);
		mocks.collectDescendants.mockReturnValue([556, 557]);
		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		await stopDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		expect(mocks.terminatePidsVerified).toHaveBeenCalledWith([555, 556, 557], expect.anything());
	});
});

describe("dev server of a dev3 task", () => {
	const DEV3_TASK = { ...TASK, agentId: "builtin-dev3" };

	beforeEach(() => {
		runs.live.clear();
		mocks.getTask.mockResolvedValue(DEV3_TASK);
	});

	it.each(["tmux", "native"] as const)("runs headless with no tmux and no pane, whichever backend it is stamped with (%s)", async (backend) => {
		useBackend(backend);

		const status = await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id, focus: true });

		for (const call of ALL_TMUX_CALLS) expect(call).not.toHaveBeenCalled();
		expect(mocks.openAuxPane).not.toHaveBeenCalled();
		expect(dev3Runs.startDev3Run).toHaveBeenCalledWith(expect.objectContaining({
			kind: "dev-server",
			name: "dev",
			cwd: "/repo/wt",
			env: expect.objectContaining({ DEV3_TASK_ID: TASK_ID, DEV3_DEV_SERVER: "dev" }),
			logPath: expect.stringMatching(/\/logs\/dev-server\.log$/),
		}));
		expect(status).toMatchObject({ backend: "headless", running: true, taskSessionName: "" });
		expect(status.servers).toMatchObject([{ name: "dev", running: true, devSessionName: "", viewerPaneId: null, panePids: [900] }]);
	});

	it("stops through the run and reaps its tree, still without tmux", async () => {
		useBackend("tmux");
		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		const status = await stopDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		expect(dev3Runs.stopDev3Run).toHaveBeenCalledWith(expect.any(String), "dev-server", "dev");
		expect(mocks.terminatePidsVerified).toHaveBeenCalledWith([900], expect.anything());
		for (const call of ALL_TMUX_CALLS) expect(call).not.toHaveBeenCalled();
		expect(status.running).toBe(false);
	});

	it("never reaps the task's own scripts or its agent's tool processes holding a pool port", async () => {
		useBackend("tmux");
		await runDevServer({ taskId: TASK_ID, projectId: PROJECT.id });
		// 4242 is a script the task runs (an app child) and 7777 something the server daemonized: both hold pool ports.
		mocks.getPortAssignments.mockReturnValue([5173, 5174]);
		mocks.findPortHolders.mockResolvedValue([{ pid: 4242, port: 5174 }, { pid: 7777, port: 5173 }] as never);
		mocks.getPidCwd.mockResolvedValue("/repo/wt");
		mocks.collectDescendants.mockImplementation((pid: number) => (pid === process.pid ? [900, 4242] : []));

		await stopDevServer({ taskId: TASK_ID, projectId: PROJECT.id });

		const reaped = mocks.terminatePidsVerified.mock.calls.flatMap(([pids]) => pids as number[]);
		expect(reaped).toContain(7777);
		expect(reaped).not.toContain(4242);
	});
});
