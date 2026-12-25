/**
 * tmuxAction killPane and tmuxKillPane: the kill runs inside the task's layout queue and
 * the call returns only after the pane's exit was reconciled, so the caller reads the
 * window as the re-cut left it. Layout actions mark the main window as the user's own.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
	killPane: vi.fn(),
	listPanes: vi.fn(),
	activePaneId: vi.fn(),
	handlePaneExited: vi.fn(),
	reapplyMainHalfLayout: vi.fn(),
	markTmuxMainHalfManual: vi.fn(),
	splitWindow: vi.fn(),
	toggleZoom: vi.fn(),
	selectLayout: vi.fn(),
	findTask: vi.fn(),
}));

vi.mock("../../pty-server", () => ({ getSessionSocket: () => "dev3", getSessionTmuxName: () => "dev3-task" }));
vi.mock("../../data", () => ({}));
vi.mock("../../port-scanner", () => ({ getPortsForTask: vi.fn() }));
vi.mock("../../resource-monitor", () => ({ boostResourceMonitor: vi.fn(), clearResourceMonitorBoost: vi.fn(), getResourceUsage: vi.fn() }));
vi.mock("../../tmux", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../tmux")>()),
	tmux: { killPane: mocks.killPane, listPanes: mocks.listPanes, activePaneId: mocks.activePaneId, splitWindow: mocks.splitWindow, toggleZoom: mocks.toggleZoom, selectLayout: mocks.selectLayout },
}));
vi.mock("../tmux-pty/dev-servers", () => ({ collectDevServerTreePids: vi.fn(), reapDevServerTree: vi.fn() }));
vi.mock("../tmux-pty/task-state", () => ({ findTaskAcrossProjects: mocks.findTask }));
vi.mock("../../main-half-layout", () => ({ reapplyMainHalfLayout: mocks.reapplyMainHalfLayout, markTmuxMainHalfManual: mocks.markTmuxMainHalfManual }));
vi.mock("../tmux-pty/task-launch", () => ({ handlePaneExited: mocks.handlePaneExited }));
vi.mock("../shared-pure", () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { tmuxAction, tmuxKillPane } from "../tmux-pty/tmux-control";

beforeEach(() => {
	vi.clearAllMocks();
	mocks.killPane.mockResolvedValue(undefined);
	mocks.handlePaneExited.mockResolvedValue(undefined);
	mocks.listPanes.mockResolvedValue([{ paneId: "%1" }, { paneId: "%2" }]);
	mocks.activePaneId.mockResolvedValue("%2");
	mocks.findTask.mockResolvedValue({ task: { id: "task-1" } });
	mocks.reapplyMainHalfLayout.mockImplementation(async (_task: unknown, _socket: string, leave?: () => Promise<unknown>) => leave?.());
});

describe("closing a tmux pane", () => {
	it("re-checks the last-pane guard inside the queue: two closes at once cannot both pass it", async () => {
		const panes = ["%1", "%2"];
		mocks.listPanes.mockImplementation(async () => panes.map((paneId) => ({ paneId })));
		mocks.killPane.mockImplementation(async (paneId: string) => {
			await new Promise((resolve) => setTimeout(resolve, 5));
			panes.splice(panes.indexOf(paneId), 1);
		});
		let tail: Promise<unknown> = Promise.resolve();
		mocks.reapplyMainHalfLayout.mockImplementation((_task: unknown, _socket: string, leave: () => Promise<unknown>) => {
			const run = tail.then(leave);
			tail = run.catch(() => {});
			return run;
		});
		const results = await Promise.all([tmuxKillPane({ taskId: "task-1", paneId: "%1" }), tmuxKillPane({ taskId: "task-1", paneId: "%2" })]);
		expect(results).toEqual([{ killed: true }, { killed: false }]);
		expect(panes).toEqual(["%2"]);
		expect(mocks.killPane).toHaveBeenCalledTimes(1);
	});

	it("kills the pane that is active when the kill runs and reconciles that same id, not the session target", async () => {
		// The focus moves to %7 while the close waits its turn in the queue.
		mocks.reapplyMainHalfLayout.mockImplementation(async (_task: unknown, _socket: string, leave: () => Promise<unknown>) => {
			mocks.activePaneId.mockResolvedValue("%7");
			return leave();
		});
		await tmuxAction({ taskId: "task-1", action: "killPane" });
		expect(mocks.killPane).toHaveBeenCalledWith("%7", { socket: "dev3" });
		expect(mocks.handlePaneExited).toHaveBeenCalledWith("task-1", "%7");
	});

	it("tmuxAction killPane refused on the last pane kills nothing and reconciles nothing", async () => {
		mocks.listPanes.mockResolvedValue([{ paneId: "%1" }]);
		await tmuxAction({ taskId: "task-1", action: "killPane" });
		expect(mocks.killPane).not.toHaveBeenCalled();
		expect(mocks.handlePaneExited).not.toHaveBeenCalled();
	});
});

