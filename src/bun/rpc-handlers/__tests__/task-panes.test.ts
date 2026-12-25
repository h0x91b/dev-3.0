import { describe, it, expect, vi, beforeEach } from "vitest";
import type { NativeTaskPanesState } from "../../native-task-panes";
import { createSplitTree, restoreSplitTree, serializeSplitTree } from "../../../shared/split-tree";

// ── Mocks (hoisted so vi.mock factories can reference them) ──────────────────

const mocks = vi.hoisted(() => ({
	reapplyMainHalfLayout: vi.fn(),
	markTmuxMainHalfManual: vi.fn(),
	cycleMainHalfLayout: vi.fn(),
	// data
	loadProjects: vi.fn(),
	loadVirtualProjects: vi.fn(),
	getTask: vi.fn(),
	// pty-server
	getSessionSocket: vi.fn(),
	getSessionTmuxName: vi.fn(),
	getTmuxLayout: vi.fn(),
	getPtyPort: vi.fn(() => 9999),
	ensureNativePanePtySession: vi.fn(),
	hasSession: vi.fn((_key: string) => true),
	reattachNativeTaskSession: vi.fn(async () => true),
	// tmux singleton methods
	tmuxSelectPane: vi.fn(),
	tmuxSelectWindow: vi.fn(),
	tmuxSelectPaneDirection: vi.fn(),
	tmuxToggleZoom: vi.fn(),
	tmuxSwapPaneStep: vi.fn(),
	tmuxSelectLayout: vi.fn(),
	tmuxNextLayout: vi.fn(),
	tmuxResizePaneDirection: vi.fn(),
	tmuxNewWindow: vi.fn(),
	tmuxSplitWindow: vi.fn(),
	tmuxKillPane: vi.fn(),
	tmuxKillWindow: vi.fn(),
	tmuxListPanes: vi.fn(),
	tmuxSetWindowOption: vi.fn(),
	tmuxUnsetWindowOption: vi.fn(),
	// task-terminal-backend
	taskTerminalBackendIdentity: vi.fn(),
	// native-task-panes
	nativeTaskPanesState: vi.fn(),
	nativeTaskPaneCommandsOf: vi.fn<(state: unknown) => Array<{ paneId: string; sessionId: string; command: string[]; shellPid: number; alive: boolean }>>(() => []),
	nativeTaskPaneLayout: vi.fn(),
	splitNativeTaskPane: vi.fn(),
	closeNativeTaskPane: vi.fn(),
	focusNativeTaskPane: vi.fn(),
	setNativeTaskPaneLayout: vi.fn(),
	listNativeTaskAgents: vi.fn(),
	stopOpenCodeServer: vi.fn(),
	stopOpenCodeServers: vi.fn(),
	// tmux-pty helpers
	readPaneLayout: vi.fn(),
	tmuxActionHelper: vi.fn(),
	tmuxKillPaneHelper: vi.fn(),
	handlePaneExited: vi.fn(),
	openUserTerminal: vi.fn(),
	terminalCommands: vi.fn(),
}));

vi.mock("../../task-workspace-guard", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../task-workspace-guard")>()),
	// Fixture worktree paths do not exist on disk; the guard has its own tests.
	assertTaskWorkspacePresent: (_project: unknown, path: string | null | undefined) => path ?? "",
	worktreeAccessState: () => "present",
}));
vi.mock("../../data", () => ({
	loadProjects: mocks.loadProjects,
	loadVirtualProjects: mocks.loadVirtualProjects,
	getTask: mocks.getTask,
}));

vi.mock("../../pty-server", () => ({
	getSessionSocket: mocks.getSessionSocket,
	getSessionTmuxName: mocks.getSessionTmuxName,
	getTmuxLayout: mocks.getTmuxLayout,
	getPtyPort: mocks.getPtyPort,
	ensureNativePanePtySession: mocks.ensureNativePanePtySession,
	hasSession: mocks.hasSession,
	reattachNativeTaskSession: mocks.reattachNativeTaskSession,
}));

vi.mock("../../tmux", () => ({
	PANE_CWD_FORMAT: "#{pane_current_path}",
	WINDOW_PANE_FORMAT: { formatString: "window-panes" },
	TMUX_WINDOW_NAME_OPTION: "@dev3_window_name",
	TmuxError: class TmuxError extends Error {
		exitCode: number;
		stderr: string;
		constructor(msg: string, exitCode = 1, stderr = "") {
			super(msg);
			this.exitCode = exitCode;
			this.stderr = stderr;
		}
	},
	tmux: {
		selectPane: mocks.tmuxSelectPane,
		selectWindow: mocks.tmuxSelectWindow,
		selectPaneDirection: mocks.tmuxSelectPaneDirection,
		toggleZoom: mocks.tmuxToggleZoom,
		swapPaneStep: mocks.tmuxSwapPaneStep,
		selectLayout: mocks.tmuxSelectLayout,
		nextLayout: mocks.tmuxNextLayout,
		resizePaneDirection: mocks.tmuxResizePaneDirection,
		newWindow: mocks.tmuxNewWindow,
		splitWindow: mocks.tmuxSplitWindow,
		killPane: mocks.tmuxKillPane,
		killWindow: mocks.tmuxKillWindow,
		listPanes: mocks.tmuxListPanes,
		setWindowOption: mocks.tmuxSetWindowOption,
		unsetWindowOption: mocks.tmuxUnsetWindowOption,
	},
}));

vi.mock("../../task-terminal-backend", () => ({
	taskTerminalBackendIdentity: mocks.taskTerminalBackendIdentity,
	openTerminalBackend: mocks.taskTerminalBackendIdentity,
}));

vi.mock("../../native-task-panes", () => ({
	nativeTaskPanesState: mocks.nativeTaskPanesState,
	nativeTaskPaneCommandsOf: mocks.nativeTaskPaneCommandsOf,
	nativeTaskPaneLayout: mocks.nativeTaskPaneLayout,
	splitNativeTaskPane: mocks.splitNativeTaskPane,
	closeNativeTaskPane: mocks.closeNativeTaskPane,
	focusNativeTaskPane: mocks.focusNativeTaskPane,
	setNativeTaskPaneLayout: mocks.setNativeTaskPaneLayout,
}));

vi.mock("../../main-half-layout", () => ({ reapplyMainHalfLayout: mocks.reapplyMainHalfLayout, markTmuxMainHalfManual: mocks.markTmuxMainHalfManual, cycleMainHalfLayout: mocks.cycleMainHalfLayout }));
vi.mock("../../native-agent-attribution", () => ({ listNativeTaskAgents: mocks.listNativeTaskAgents }));
vi.mock("../../opencode-server", () => ({
	stopOpenCodeServer: mocks.stopOpenCodeServer,
	stopOpenCodeServers: mocks.stopOpenCodeServers,
}));

vi.mock("../tmux-pty", () => ({
	readPaneLayout: mocks.readPaneLayout,
	tmuxAction: mocks.tmuxActionHelper,
	tmuxKillPane: mocks.tmuxKillPaneHelper,
	handlePaneExited: mocks.handlePaneExited,
}));

vi.mock("../tmux-pty/dev3-terminal", () => ({ openUserTerminal: mocks.openUserTerminal }));
vi.mock("../../dev3-terminal-commands", () => ({ terminalCommands: mocks.terminalCommands }));

import { taskPanesHandlers } from "../task-panes";
import { ptyWsUrl } from "../../pty-server-access";

// ── Shared fixtures ──────────────────────────────────────────────────────────

const TASK_ID = "aaaaaaaa-0000-0000-0000-000000000001";
const tmuxTask = { id: TASK_ID, terminalBackend: undefined } as any;
const nativeTask = { id: TASK_ID, terminalBackend: "native", worktreePath: "/tmp/wt", title: "T", branchName: "b" } as any;

/** Minimal TmuxLayout for two panes in one 100×40-cell window. */
const twoPane80TmuxLayout = {
	sessionName: "dev3-aaaaaaaa",
	exists: true,
	windows: [{ index: 0, name: "main", active: true, panes: 2, zoomed: false }],
	panes: [
		{ windowIndex: 0, paneId: "%1", active: true,  left: 0,  top: 0, width: 50, height: 40, command: "claude", title: "Agent" },
		{ windowIndex: 0, paneId: "%2", active: false, left: 50, top: 0, width: 50, height: 40, command: "bash",   title: ""      },
	],
};

/** readPaneLayout response for the above two-pane window. */
const twoPane80PaneLayout = {
	count: 2,
	activeIndex: 0,
	zoomed: false,
	paneIds: ["%1", "%2"],
	labels: ["Agent", ""],
};

/** A single-pane native state with a fresh SplitTree. */
function makeSingleNativeState(): NativeTaskPanesState {
	const tree = createSplitTree();
	return {
		taskId: TASK_ID,
		panes: [{ paneId: "pane-1", sessionId: "sess-1", hostPid: 100, shellPid: 101, cols: 80, rows: 24, alive: true }],
		layout: serializeSplitTree(tree),
		activePaneId: "pane-1",
	};
}

/** A two-pane native state (pane-1 left, pane-2 right). */
function makeTwoPaneNativeState(): NativeTaskPanesState {
	let tree = createSplitTree();
	tree = { ...tree, root: {
		type: "split", id: "split-1", orientation: "horizontal", ratio: 0.5,
		first: { type: "pane", id: "pane-1" },
		second: { type: "pane", id: "pane-2" },
	}, nextSplitOrdinal: 2, nextPaneOrdinal: 3 };
	return {
		taskId: TASK_ID,
		panes: [
			{ paneId: "pane-1", sessionId: "sess-1", hostPid: 100, shellPid: 101, cols: 80, rows: 24, alive: true },
			{ paneId: "pane-2", sessionId: "sess-2", hostPid: 102, shellPid: 103, cols: 80, rows: 24, alive: true },
		],
		layout: serializeSplitTree(tree),
		activePaneId: "pane-1",
	};
}

/** Three windows: @1 holds the agent pane, @2 is active with two panes, @3 is a shell. */
const threeWindowPanes = [
	{ windowId: "@1", windowActive: false, paneId: "%1", agent: true },
	{ windowId: "@2", windowActive: true, paneId: "%2", agent: false },
	{ windowId: "@2", windowActive: true, paneId: "%5", agent: false },
	{ windowId: "@3", windowActive: false, paneId: "%3", agent: false },
];

// ── Setup ────────────────────────────────────────────────────────────────────

beforeEach(() => {
	vi.clearAllMocks();
	mocks.cycleMainHalfLayout.mockResolvedValue("fallback");
	// The close runs inside the re-cut, as it does in main-half-layout.
	mocks.reapplyMainHalfLayout.mockImplementation(async (_task: unknown, _socket: string, leave?: () => Promise<unknown>) => leave?.());
	// Default: both paths find the task
	mocks.loadProjects.mockResolvedValue([{ id: "proj-1" }]);
	mocks.loadVirtualProjects.mockResolvedValue([]);
	mocks.getTask.mockImplementation((_proj: any, taskId: string) => {
		if (taskId === TASK_ID) return Promise.resolve(tmuxTask);
		throw new Error("not found");
	});
	mocks.taskTerminalBackendIdentity.mockReturnValue("tmux");
	mocks.getSessionSocket.mockReturnValue("dev3-sock");
	mocks.getSessionTmuxName.mockReturnValue("dev3-aaaaaaaa");
	mocks.getTmuxLayout.mockResolvedValue(twoPane80TmuxLayout);
	mocks.readPaneLayout.mockResolvedValue(twoPane80PaneLayout);
	mocks.tmuxActionHelper.mockResolvedValue(undefined);
	mocks.tmuxKillPaneHelper.mockResolvedValue({ killed: true });
	mocks.handlePaneExited.mockResolvedValue(undefined);
	mocks.tmuxSelectPane.mockResolvedValue(undefined);
	mocks.tmuxSelectPaneDirection.mockResolvedValue(undefined);
	mocks.tmuxToggleZoom.mockResolvedValue(undefined);
	mocks.tmuxSwapPaneStep.mockResolvedValue(undefined);
	mocks.tmuxSelectLayout.mockResolvedValue(undefined);
	mocks.tmuxNextLayout.mockResolvedValue(undefined);
	mocks.tmuxResizePaneDirection.mockResolvedValue(undefined);
	mocks.tmuxNewWindow.mockResolvedValue(undefined);
	mocks.tmuxKillWindow.mockResolvedValue(undefined);
	mocks.tmuxListPanes.mockResolvedValue(threeWindowPanes);
	mocks.ensureNativePanePtySession.mockResolvedValue(undefined);
	mocks.hasSession.mockReturnValue(true);
	mocks.reattachNativeTaskSession.mockResolvedValue(true);
	mocks.nativeTaskPanesState.mockResolvedValue(makeTwoPaneNativeState());
	mocks.listNativeTaskAgents.mockResolvedValue([]);
	mocks.stopOpenCodeServer.mockResolvedValue(undefined);
	mocks.stopOpenCodeServers.mockResolvedValue(undefined);
	// The action path reads the layout only; in production it is the same tree the
	// full state serializes, so derive it from whatever a case set up.
	mocks.nativeTaskPaneLayout.mockImplementation(async () => {
		const state = await mocks.nativeTaskPanesState();
		return state?.layout ? restoreSplitTree(state.layout) : null;
	});
	mocks.splitNativeTaskPane.mockImplementation(async () => {
		const state = makeTwoPaneNativeState();
		return { paneId: "pane-2", state };
	});
	mocks.focusNativeTaskPane.mockImplementation(async (_taskId: string, paneId: string) => {
		const s = makeTwoPaneNativeState();
		return { ...s, activePaneId: paneId };
	});
	mocks.closeNativeTaskPane.mockResolvedValue({ sessionTornDown: false, state: makeTwoPaneNativeState() });
	mocks.setNativeTaskPaneLayout.mockImplementation(async (_taskId: string, tree: any) => {
		return { ...makeTwoPaneNativeState(), layout: serializeSplitTree(tree) };
	});
});

// ── taskPaneState ─────────────────────────────────────────────────────────────

describe("taskPaneState", () => {
	it("names the agent's tmux pane: registry wins, oldest without one, null once gone, undefined without a task", async () => {
		// No registry → the oldest pane.
		expect((await taskPanesHandlers.taskPaneState({ taskId: TASK_ID })).agentPaneId).toBe("%1");

		// Registry names the pane wherever a swap moved it.
		mocks.getTask.mockResolvedValue({ ...tmuxTask, sessionState: { panes: [{ paneId: "%2" }] } });
		expect((await taskPanesHandlers.taskPaneState({ taskId: TASK_ID })).agentPaneId).toBe("%2");
		// ...and keeps naming it after a pane action.
		const afterAction = await taskPanesHandlers.taskPaneAction({ taskId: TASK_ID, action: { kind: "swapStep", step: "next" } });
		expect(afterAction.agentPaneId).toBe("%2");

		// Registry pane in another window.
		mocks.getTask.mockResolvedValue({ ...tmuxTask, sessionState: { panes: [{ paneId: "%7" }] } });
		mocks.getTmuxLayout.mockResolvedValue({
			...twoPane80TmuxLayout,
			windows: [...twoPane80TmuxLayout.windows, { index: 1, name: "agent", active: false, panes: 1, zoomed: false }],
			panes: [...twoPane80TmuxLayout.panes, { windowIndex: 1, paneId: "%7", active: true, left: 0, top: 0, width: 100, height: 40, command: "claude", title: "" }],
		});
		const otherWindow = await taskPanesHandlers.taskPaneState({ taskId: TASK_ID });
		expect(otherWindow.panes.map((pane) => pane.paneId)).toEqual(["%1", "%2"]);
		expect(otherWindow.agentPaneId).toBe("%7");

		// Registry pane gone.
		mocks.getTmuxLayout.mockResolvedValue(twoPane80TmuxLayout);
		mocks.getTask.mockResolvedValue({ ...tmuxTask, sessionState: { panes: [{ paneId: "%9" }] } });
		expect((await taskPanesHandlers.taskPaneState({ taskId: TASK_ID })).agentPaneId).toBeNull();

		// Task missing.
		mocks.getTask.mockRejectedValue(new Error("not found"));
		expect((await taskPanesHandlers.taskPaneState({ taskId: TASK_ID })).agentPaneId).toBeUndefined();
	});
});

// ── taskPaneAction — tmux path ────────────────────────────────────────────────

describe("taskPaneAction (tmux)", () => {
	const act = (action: Parameters<typeof taskPanesHandlers.taskPaneAction>[0]["action"]) =>
		taskPanesHandlers.taskPaneAction({ taskId: TASK_ID, action });

	it("close routes a named pane to tmuxKillPane (passing force) and a bare close to killPane", async () => {
		await act({ kind: "close", paneId: "%2" });
		expect(mocks.tmuxKillPaneHelper).toHaveBeenLastCalledWith(expect.objectContaining({ taskId: TASK_ID, paneId: "%2", force: undefined }));
		await act({ kind: "close", paneId: "%1", force: true });
		expect(mocks.tmuxKillPaneHelper).toHaveBeenLastCalledWith(expect.objectContaining({ paneId: "%1", force: true }));
		await act({ kind: "close" });
		expect(mocks.tmuxActionHelper).toHaveBeenCalledWith(expect.objectContaining({ action: "killPane" }));
	});
});

// ── taskPaneAction — native path ──────────────────────────────────────────────

describe("taskPaneAction (native)", () => {
	beforeEach(() => {
		mocks.taskTerminalBackendIdentity.mockReturnValue("native");
		mocks.getTask.mockResolvedValue(nativeTask);
	});

	const act = (action: Parameters<typeof taskPanesHandlers.taskPaneAction>[0]["action"]) =>
		taskPanesHandlers.taskPaneAction({ taskId: TASK_ID, action });

	it("close: two panes close freely; the last pane is refused without force and torn down with it", async () => {
		mocks.listNativeTaskAgents.mockResolvedValue([{ paneId: "pane-2", sessionId: "ses-2" }]);
		mocks.closeNativeTaskPane.mockResolvedValue({ sessionTornDown: false, state: makeSingleNativeState() });
		// The layout is read twice before the close (the action, then the guard inside the queue); the state is read again after the re-cut.
		mocks.nativeTaskPanesState.mockResolvedValueOnce(makeTwoPaneNativeState()).mockResolvedValueOnce(makeTwoPaneNativeState()).mockResolvedValue(makeSingleNativeState());
		const two = await act({ kind: "close", paneId: "pane-2" });
		expect(mocks.closeNativeTaskPane).toHaveBeenCalledWith(TASK_ID, "pane-2");
		expect(mocks.stopOpenCodeServer).toHaveBeenCalledWith(TASK_ID, "ses-2");
		expect(mocks.reapplyMainHalfLayout).toHaveBeenCalledTimes(1);
		expect(two.panes).toHaveLength(1);

		mocks.closeNativeTaskPane.mockClear();
		mocks.nativeTaskPanesState.mockResolvedValue(makeSingleNativeState());
		const refused = await act({ kind: "close", force: false });
		expect(mocks.closeNativeTaskPane).not.toHaveBeenCalled();
		expect(refused.panes).toHaveLength(1); // unchanged

		mocks.closeNativeTaskPane.mockResolvedValue({ sessionTornDown: true, state: null });
		const forced = await act({ kind: "close", force: true });
		expect(mocks.closeNativeTaskPane).toHaveBeenCalledWith(TASK_ID, "pane-1");
		expect(forced.panes).toHaveLength(0);
	});

	it("close: two closes at once on the last two panes cannot both pass the last-pane guard, and a refusal is not a teardown", async () => {
		let open = 2;
		mocks.nativeTaskPanesState.mockImplementation(async () => (open === 2 ? makeTwoPaneNativeState() : makeSingleNativeState()));
		mocks.closeNativeTaskPane.mockImplementation(async () => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			open = 1;
			return { sessionTornDown: false, state: makeSingleNativeState() };
		});
		let tail: Promise<unknown> = Promise.resolve();
		mocks.reapplyMainHalfLayout.mockImplementation((_task: unknown, _socket: string, leave: () => Promise<unknown>) => {
			const run = tail.then(leave);
			tail = run.catch(() => {});
			return run;
		});
		const [first, second] = await Promise.all([act({ kind: "close", paneId: "pane-2" }), act({ kind: "close", paneId: "pane-1" })]);
		expect(mocks.closeNativeTaskPane).toHaveBeenCalledTimes(1);
		expect(mocks.closeNativeTaskPane).toHaveBeenCalledWith(TASK_ID, "pane-2");
		expect(first.panes).toHaveLength(1);
		expect(second.panes).toHaveLength(1);
		expect(mocks.stopOpenCodeServers).not.toHaveBeenCalled();
	});

	it("native path issues NO tmux call — ever", async () => {
		// Exercise the most common native actions and verify the tmux singleton is untouched
		await act({ kind: "splitH" });
		await act({ kind: "zoom" });
		await act({ kind: "focus", paneId: "pane-2" });

		expect(mocks.tmuxSelectPane).not.toHaveBeenCalled();
		expect(mocks.tmuxSelectPaneDirection).not.toHaveBeenCalled();
		expect(mocks.tmuxToggleZoom).not.toHaveBeenCalled();
		expect(mocks.tmuxSelectLayout).not.toHaveBeenCalled();
		expect(mocks.tmuxNextLayout).not.toHaveBeenCalled();
		expect(mocks.tmuxResizePaneDirection).not.toHaveBeenCalled();
		expect(mocks.tmuxActionHelper).not.toHaveBeenCalled();
		expect(mocks.tmuxKillPaneHelper).not.toHaveBeenCalled();
	});
});

// ── native layoutPreset detection ────────────────────────────────────────────

// ── tmux windows ──────────────────────────────────────────────────────────────

describe("windows beside dev3 Agent", () => {
	const dev3Task = { id: TASK_ID, projectId: "p1", agentId: "builtin-dev3", sessionState: null, userTerminal: { backend: "tmux", openedAt: "x" } } as any;
	beforeEach(() => mocks.getTask.mockResolvedValue(dev3Task));

	it("asks before closing one that still runs something or cannot be told, and closes an idle one at once", async () => {
		for (const commands of [["bun test --watch"], null]) {
			mocks.terminalCommands.mockResolvedValueOnce(commands);
			expect(await taskPanesHandlers.tmuxCloseWindow({ taskId: TASK_ID, windowId: "@3" })).toEqual({ closed: false, reason: "busy", windowId: "@3", commands });
		}
		expect(mocks.tmuxKillWindow).not.toHaveBeenCalled();
		mocks.terminalCommands.mockResolvedValueOnce([]);
		expect(await taskPanesHandlers.tmuxCloseWindow({ taskId: TASK_ID, windowId: "@3" })).toEqual({ closed: true });
		mocks.terminalCommands.mockClear();
		expect(await taskPanesHandlers.tmuxCloseWindow({ taskId: TASK_ID, windowId: "@2", force: true })).toEqual({ closed: true });
		expect(mocks.terminalCommands).not.toHaveBeenCalled();
	});
});

describe("tmuxCloseWindow", () => {
	it("refuses the agent's window without force (naming it for the retry) and closes it once forced", async () => {
		expect(await taskPanesHandlers.tmuxCloseWindow({ taskId: TASK_ID, windowId: "@1" })).toEqual({ closed: false, reason: "agentWindow", windowId: "@1" });
		expect(mocks.tmuxKillWindow).not.toHaveBeenCalled();

		expect(await taskPanesHandlers.tmuxCloseWindow({ taskId: TASK_ID, windowId: "@1", force: true })).toEqual({ closed: true });
		expect(mocks.tmuxKillWindow).toHaveBeenCalledWith("@1", { socket: "dev3-sock" });
	});

	it("kills nothing for a malformed id, a window already gone, or the last window even forced", async () => {
		expect(await taskPanesHandlers.tmuxCloseWindow({ taskId: TASK_ID, windowId: "dev3-x:1" })).toEqual({ closed: false, reason: "notFound" });
		expect(await taskPanesHandlers.tmuxCloseWindow({ taskId: TASK_ID, windowId: "@9" })).toEqual({ closed: false, reason: "notFound" });
		mocks.tmuxListPanes.mockResolvedValue([{ windowId: "@1", windowActive: true, paneId: "%1", agent: false }]);
		expect(await taskPanesHandlers.tmuxCloseWindow({ taskId: TASK_ID, force: true })).toEqual({ closed: false, reason: "lastWindow" });
		expect(mocks.tmuxKillWindow).not.toHaveBeenCalled();
	});
});

describe("tmuxRenameWindow", () => {
	beforeEach(() => {
		mocks.tmuxSetWindowOption.mockReset().mockResolvedValue(undefined);
		mocks.tmuxUnsetWindowOption.mockReset().mockResolvedValue(undefined);
	});

	it("never touches a window outside the task's session or a malformed id", async () => {
		expect(await taskPanesHandlers.tmuxRenameWindow({ taskId: TASK_ID, windowId: "@9", name: "x" })).toEqual({ renamed: false });
		expect(await taskPanesHandlers.tmuxRenameWindow({ taskId: TASK_ID, windowId: "dev3-x:1", name: "x" })).toEqual({ renamed: false });
		expect(mocks.tmuxSetWindowOption).not.toHaveBeenCalled();
	});
});

// ── Redundant work on the action path (seq 1382) ──────────────────────────────

// ── getPanePtyUrl ─────────────────────────────────────────────────────────────

const nativeTaskWithWorktree = { id: TASK_ID, terminalBackend: "native", worktreePath: "/tmp/wt" } as any;

describe("getPanePtyUrl", () => {
	beforeEach(() => {
		mocks.taskTerminalBackendIdentity.mockReturnValue("native");
		mocks.getTask.mockImplementation((_proj: any, taskId: string) => {
			if (taskId === TASK_ID) return Promise.resolve(nativeTaskWithWorktree);
			throw new Error("not found");
		});
		mocks.nativeTaskPanesState.mockResolvedValue(makeTwoPaneNativeState());
	});

	// The bug: only the process that LAUNCHED the task holds the bare-key session,
	// so every other viewer got `Unknown session` for pane-1 while panes 2..N —
	// registered lazily on this very call — attached fine.
	it("rebinds the first pane when this app process did not launch the task, never spawning a replacement", async () => {
		mocks.hasSession.mockReturnValue(false);
		mocks.reattachNativeTaskSession.mockResolvedValue(true);

		const result = await taskPanesHandlers.getPanePtyUrl({ taskId: TASK_ID, paneId: "pane-1" });

		expect(mocks.reattachNativeTaskSession).toHaveBeenCalledWith(TASK_ID, "proj-1", "/tmp/wt");
		expect(result).toEqual({ url: ptyWsUrl(9999, TASK_ID) });
		expect(mocks.splitNativeTaskPane).not.toHaveBeenCalled();
		expect(mocks.ensureNativePanePtySession).not.toHaveBeenCalled();
	});

	it("reports the first pane gone when its host cannot be rebound — never a dead URL", async () => {
		mocks.hasSession.mockReturnValue(false);
		mocks.reattachNativeTaskSession.mockResolvedValue(false);

		const result = await taskPanesHandlers.getPanePtyUrl({ taskId: TASK_ID, paneId: "pane-1" });

		expect(result).toEqual({ gone: true });
	});
});
