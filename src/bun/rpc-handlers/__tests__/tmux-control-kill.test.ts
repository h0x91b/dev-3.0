/**
 * tmuxAction killPane and tmuxKillPane: the call returns only after the pane's
 * exit was reconciled, so the caller reads the window as the re-cut left it.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const mocks = vi.hoisted(() => ({
	killPane: vi.fn(),
	listPanes: vi.fn(),
	activePaneId: vi.fn(),
	handlePaneExited: vi.fn(),
}));

vi.mock("../../pty-server", () => ({ getSessionSocket: () => "dev3", getSessionTmuxName: () => "dev3-task" }));
vi.mock("../../data", () => ({}));
vi.mock("../../port-scanner", () => ({ getPortsForTask: vi.fn() }));
vi.mock("../../resource-monitor", () => ({ boostResourceMonitor: vi.fn(), clearResourceMonitorBoost: vi.fn(), getResourceUsage: vi.fn() }));
vi.mock("../../tmux", async (importOriginal) => ({
	...(await importOriginal<typeof import("../../tmux")>()),
	tmux: { killPane: mocks.killPane, listPanes: mocks.listPanes, activePaneId: mocks.activePaneId },
}));
vi.mock("../tmux-pty/dev-servers", () => ({ collectDevServerTreePids: vi.fn(), reapDevServerTree: vi.fn() }));
vi.mock("../tmux-pty/task-launch", () => ({ handlePaneExited: mocks.handlePaneExited }));
vi.mock("../shared-pure", () => ({ log: { debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() } }));

import { tmuxAction, tmuxKillPane } from "../tmux-pty/tmux-control";

beforeEach(() => {
	vi.clearAllMocks();
	mocks.killPane.mockResolvedValue(undefined);
	mocks.listPanes.mockResolvedValue([{ paneId: "%1" }, { paneId: "%2" }]);
	mocks.activePaneId.mockResolvedValue("%2");
});

/** A reconcile that stays pending until released, to see whether the caller waits for it. */
function slowReconcile() {
	let release!: () => void;
	mocks.handlePaneExited.mockReturnValue(new Promise<void>((resolve) => (release = resolve)));
	return release;
}

describe("closing a tmux pane", () => {
	it("tmuxAction killPane waits for the exit to be reconciled", async () => {
		const release = slowReconcile();
		let done = false;
		const call = tmuxAction({ taskId: "task-1", action: "killPane" }).then(() => (done = true));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(mocks.handlePaneExited).toHaveBeenCalledWith("task-1", "%2");
		expect(done).toBe(false);
		release();
		await call;
		expect(done).toBe(true);
	});

	it("tmuxKillPane waits for the exit to be reconciled", async () => {
		const release = slowReconcile();
		let done = false;
		const call = tmuxKillPane({ taskId: "task-1", paneId: "%1" }).then(() => (done = true));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(mocks.handlePaneExited).toHaveBeenCalledWith("task-1", "%1");
		expect(done).toBe(false);
		release();
		await expect(call).resolves.toBe(true);
	});

	it("still answers when the reconcile fails", async () => {
		mocks.handlePaneExited.mockRejectedValue(new Error("registry unreadable"));
		await expect(tmuxKillPane({ taskId: "task-1", paneId: "%1" })).resolves.toEqual({ killed: true });
	});
});
