/**
 * extra-agent-split — where "+ Agent" and a woken task put extra agent panes.
 *
 * What must hold: the anchors come from the given main pane id, never from focus; a
 * managed window gets the new agent last in the right half and is re-cut once; a window
 * the user rearranged gets one plain local split and no re-cut; a missing main pane falls
 * back to splitting the active pane; a failed managed split falls back to a local one;
 * a wake of many agents re-cuts after every split.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Task } from "../../shared/types";
import { parseLayoutCells, planMainHalfLayout } from "../../shared/main-half-layout";
import { closePane, createSplitTree, getPaneRects, splitPane } from "../../shared/split-tree";

const mocks = vi.hoisted(() => ({
	listPanes: vi.fn(),
	selectLayout: vi.fn(),
	setWindowOption: vi.fn(),
	displayMessage: vi.fn(),
	resizeWindow: vi.fn(),
	unsetWindowOption: vi.fn(),
	splitTaskPaneRaw: vi.fn(),
	getProject: vi.fn(),
	getTask: vi.fn(),
	nativeTaskPaneLayout: vi.fn(),
	nativeTaskPanesState: vi.fn(),
	setNativeTaskPaneLayout: vi.fn(),
	backend: vi.fn(() => "tmux"),
	baselines: new Map<string, unknown>(),
}));

vi.mock("../tmux", () => ({
	MAIN_HALF_LAYOUT_FORMAT: { formatString: "" },
	WINDOW_SIZE_FORMAT: { formatString: "" },
	TMUX_MAIN_HALF_LAYOUT_OPTION: "@dev3_main_half_layout",
	TMUX_MAIN_HALF_ARRANGEMENT_OPTION: "@dev3_main_half_arrangement",
	taskSessionName: (taskId: string) => `dev3-task-${taskId}`,
	tmux: {
		listPanes: mocks.listPanes,
		selectLayout: mocks.selectLayout,
		setWindowOption: mocks.setWindowOption,
		displayMessage: mocks.displayMessage,
		resizeWindow: mocks.resizeWindow,
		unsetWindowOption: mocks.unsetWindowOption,
	},
}));
vi.mock("../task-aux-panes", () => ({ splitTaskPaneRaw: mocks.splitTaskPaneRaw }));
vi.mock("../data", () => ({ getProject: mocks.getProject, getTask: mocks.getTask }));
vi.mock("../native-task-panes", () => ({
	nativeTaskPaneLayout: mocks.nativeTaskPaneLayout,
	storedNativeTaskPaneLayout: async (taskId: string) => {
		const tree = await mocks.nativeTaskPaneLayout(taskId);
		return tree ? { tree, mainHalf: mocks.baselines.get(taskId) } : null;
	},
	nativeTaskPaneWindow: async (taskId: string) => {
		const tree = await mocks.nativeTaskPaneLayout(taskId);
		return tree ? { tree, panes: (await mocks.nativeTaskPanesState(taskId))?.panes ?? [], mainHalf: mocks.baselines.get(taskId) } : null;
	},
	nativeTaskPanesState: mocks.nativeTaskPanesState,
	publishNativeTaskPaneLayout: async (taskId: string, tree: unknown, options?: { mainHalf?: unknown }) => {
		if (options?.mainHalf) mocks.baselines.set(taskId, options.mainHalf);
		return mocks.setNativeTaskPaneLayout(taskId, tree, options);
	},
	setNativeMainHalf: async (taskId: string, baseline: unknown) => void (baseline === undefined ? mocks.baselines.delete(taskId) : mocks.baselines.set(taskId, baseline)),
}));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: mocks.backend }));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { giveWindowRoom, splitExtraAgentPane } from "../extra-agent-split";

const TASK = { id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", seq: 7, projectId: "p1", worktreePath: "/wt" } as unknown as Task;
const LAUNCH = {
	task: TASK,
	cwd: "/wt",
	socket: "dev3",
	tmuxCommand: "bash run.sh",
	nativeLaunch: { executable: "bash", argv: ["run.sh"] },
};
const layoutOf = (count: number) => planMainHalfLayout({ width: 332, height: 93, paneIds: Array.from({ length: count }, (_, i) => `%${i}`) })!.layout;

function windowRows(layout: string, stored = "", order?: string[]) {
	return (order ?? [...parseLayoutCells(layout)!.panes.keys()]).map((paneId, paneIndex) => ({ windowId: "@1", windowActive: true, paneIndex, paneId, zoomed: false, stored, layout }));
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.baselines.clear();
	mocks.backend.mockReturnValue("tmux");
	mocks.getProject.mockResolvedValue({ id: "p1" });
	mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ main: true, paneId: "%0" }] } });
	mocks.listPanes.mockResolvedValue([]);
	mocks.selectLayout.mockResolvedValue(undefined);
	mocks.setWindowOption.mockResolvedValue(undefined);
	mocks.resizeWindow.mockResolvedValue(undefined);
	mocks.unsetWindowOption.mockResolvedValue(undefined);
	mocks.setNativeTaskPaneLayout.mockResolvedValue(undefined);
	mocks.nativeTaskPanesState.mockResolvedValue({ panes: [{ paneId: "pane-1", cols: 110, rows: 50 }] });
	mocks.splitTaskPaneRaw.mockResolvedValue({ backend: "tmux", paneId: "%9" });
});

describe("splitExtraAgentPane on tmux, managed window", () => {
	it("splits the main pane to the right for the first extra agent, then re-cuts the window", async () => {
		mocks.splitTaskPaneRaw.mockResolvedValue({ backend: "tmux", paneId: "%1" });
		mocks.listPanes.mockResolvedValueOnce(windowRows(layoutOf(1))).mockResolvedValueOnce(windowRows(layoutOf(2)));
		const handle = await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: [] });

		expect(handle).toEqual({ backend: "tmux", paneId: "%1" });
		expect(mocks.splitTaskPaneRaw).toHaveBeenCalledWith(expect.objectContaining({ placement: "right", size: "", tmuxTarget: "%0", nativeAnchor: "%0" }));
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(2), { socket: "dev3" });
	});

	it("splits the last pane downwards so the new agent lands at the bottom, then cuts three even rows", async () => {
		const skewed = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x46,167,0,1,165x23,167,47,2,165x22,167,71,3]}";
		mocks.splitTaskPaneRaw.mockResolvedValue({ backend: "tmux", paneId: "%3" });
		mocks.listPanes.mockResolvedValueOnce(windowRows(layoutOf(3), layoutOf(3))).mockResolvedValueOnce(windowRows(skewed, layoutOf(3)));
		await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: ["%1", "%2"] });

		expect(mocks.splitTaskPaneRaw).toHaveBeenCalledWith(expect.objectContaining({ placement: "below", size: "", tmuxTarget: "%2" }));
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(4), { socket: "dev3" });
	});

	it("appends to the end even when a viewer or a shell shares the right half", async () => {
		// %2 is not an agent: it is still the last pane, so it is what gets split.
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), layoutOf(3)));
		await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: ["%1"] });
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0].tmuxTarget).toBe("%2");
	});

	it("passes no focus request, so the split never moves focus", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(2), layoutOf(2)));
		await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: [] });
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0].focus).toBeUndefined();
	});

	it("passes an explicit focus request through", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(2), layoutOf(2)));
		await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: [], focus: true });
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0].focus).toBe(true);
	});

	it("falls back to a local split when the last pane is too small to split, and keeps the new pane", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), layoutOf(3)));
		mocks.splitTaskPaneRaw.mockRejectedValueOnce(new Error("no space for new pane")).mockResolvedValueOnce({ backend: "tmux", paneId: "%8" });
		const handle = await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: ["%1", "%2"] });

		expect(handle.paneId).toBe("%8");
		expect(mocks.splitTaskPaneRaw).toHaveBeenCalledTimes(2);
		expect(mocks.splitTaskPaneRaw.mock.calls[1][0].tmuxTarget).toMatch(/^%[12]$/);
	});

	it("lets the error out when even the local split fails", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(2), layoutOf(2)));
		mocks.splitTaskPaneRaw.mockRejectedValue(new Error("tmux split-window failed"));
		await expect(splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: [] })).rejects.toThrow("tmux split-window failed");
	});
});

describe("wake: six agents beside the main pane on the default terminal size", () => {
	/** A tiny tmux: panes in index order with cells; a split halves its target, select-layout deals cells out by index. */
	function fakeWindow(width: number, height: number) {
		const rects = new Map<string, { left: number; top: number; width: number; height: number }>([["%0", { left: 0, top: 0, width, height }]]);
		const order = ["%0"];
		let stored = "";
		let next = 1;
		const layoutText = () => `0000,${width}x${height},0,0{${order.map((id) => { const r = rects.get(id)!; return `${r.width}x${r.height},${r.left},${r.top},${id.slice(1)}`; }).join(",")}}`;
		mocks.listPanes.mockImplementation(async () => order.map((paneId, paneIndex) => ({ windowId: "@1", windowActive: true, paneIndex, paneId, zoomed: false, stored, layout: layoutText() })));
		mocks.selectLayout.mockImplementation(async (_window: string, layout: string) => {
			[...parseLayoutCells(layout)!.panes.values()].forEach((rect, i) => rects.set(order[i], rect));
		});
		mocks.setWindowOption.mockImplementation(async (_window: string, _option: string, value: string) => { stored = value; });
		mocks.splitTaskPaneRaw.mockImplementation(async (spec: { tmuxTarget: string; placement: string }) => {
			const target = rects.get(spec.tmuxTarget)!;
			const horizontal = spec.placement === "right";
			const size = horizontal ? target.width : target.height;
			if (size < 3) throw new Error("no space for new pane");
			const added = Math.floor((size - 1) / 2);
			const kept = size - 1 - added;
			const paneId = `%${next++}`;
			rects.set(paneId, horizontal ? { ...target, left: target.left + kept + 1, width: added } : { ...target, top: target.top + kept + 1, height: added });
			rects.set(spec.tmuxTarget, horizontal ? { ...target, width: kept } : { ...target, height: kept });
			order.splice(order.indexOf(spec.tmuxTarget) + 1, 0, paneId);
			return { backend: "tmux", paneId };
		});
		return { rects, order };
	}

	it("every agent splits the last pane, each split is followed by the layout, and no split falls back to a local one", async () => {
		const window = fakeWindow(220, 50);
		const extras: string[] = [];
		for (let i = 0; i < 6; i++) {
			const handle = await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: [...extras] });
			extras.push(handle.paneId);
		}

		const targets = mocks.splitTaskPaneRaw.mock.calls.map(([spec]) => spec.tmuxTarget);
		expect(targets).toEqual(["%0", "%1", "%2", "%3", "%4", "%5"]);
		expect(mocks.setWindowOption).toHaveBeenCalledTimes(6);
		const expected = planMainHalfLayout({ width: 220, height: 50, paneIds: window.order });
		expect(mocks.setWindowOption).toHaveBeenLastCalledWith("@1", "@dev3_main_half_layout", expected!.layout, { socket: "dev3" });
		expect(window.rects.get("%0")).toMatchObject({ left: 0, width: 110, height: 50 });
		for (const id of extras) expect(window.rects.get(id)!.height).toBeGreaterThanOrEqual(8);
	});
});

describe("splitExtraAgentPane on tmux, window the user rearranged", () => {
	const dragged = "0000,332x93,0,0{150x93,0,0,0,181x93,151,0[165x46,151,0,1,165x46,151,47,2]}";

	it("halves the biggest agent pane and re-cuts nothing", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(dragged, layoutOf(3)));
		await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: ["%1", "%2"] });

		expect(mocks.splitTaskPaneRaw).toHaveBeenCalledTimes(1);
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0].tmuxTarget).toBe("%1");
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		// The only write is the note that the window is the user's now.
		expect(mocks.setWindowOption.mock.calls.map((call) => call[2])).toEqual(["manual"]);
	});

	it("halves the main pane for the first agent beside a dragged main", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,332x93,0,0{150x93,0,0,0,181x93,151,0,9}", layoutOf(2)));
		await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: [] });
		expect(mocks.splitTaskPaneRaw).toHaveBeenCalledWith(expect.objectContaining({ placement: "right", size: "50%", tmuxTarget: "%0" }));
	});

	it("splits locally in a zoomed window and leaves a pending marker for the next event to re-cut it", async () => {
		const zoomed = (rows: ReturnType<typeof windowRows>) => rows.map((row) => ({ ...row, zoomed: true }));
		mocks.splitTaskPaneRaw.mockResolvedValue({ backend: "tmux", paneId: "%3" });
		mocks.listPanes.mockResolvedValueOnce(zoomed(windowRows(layoutOf(3), layoutOf(3)))).mockResolvedValue(zoomed(windowRows(layoutOf(4), layoutOf(3))));
		await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: ["%1", "%2"] });
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", "pending", { socket: "dev3" });
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0].tmuxTarget).toMatch(/^%[12]$/);
	});
});

describe("splitExtraAgentPane without a main pane", () => {
	it("splits the active pane when the main pane is not alive", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3)));
		await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%7", extraPaneIds: [] });
		expect(mocks.splitTaskPaneRaw).toHaveBeenCalledWith(expect.objectContaining({ placement: "right", size: "" }));
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0].tmuxTarget).toBeUndefined();
		expect(mocks.selectLayout).not.toHaveBeenCalled();
	});

	it("splits the active pane when the main pane is not known", async () => {
		await splitExtraAgentPane({ ...LAUNCH, mainPaneId: null, extraPaneIds: [] });
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0].tmuxTarget).toBeUndefined();
		expect(mocks.listPanes).not.toHaveBeenCalled();
	});

	it("splits the active pane when tmux cannot list the panes", async () => {
		mocks.listPanes.mockRejectedValue(new Error("no server"));
		await splitExtraAgentPane({ ...LAUNCH, mainPaneId: "%0", extraPaneIds: [] });
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0].tmuxTarget).toBeUndefined();
	});
});

describe("splitExtraAgentPane on native", () => {
	// The layout applied last is remembered per task: every test gets its own.
	let launch = LAUNCH;
	beforeEach(() => {
		launch = { ...LAUNCH, task: { ...TASK, id: crypto.randomUUID() } as Task };
		mocks.backend.mockReturnValue("native");
		mocks.splitTaskPaneRaw.mockResolvedValue({ backend: "native", paneId: "pane-2" });
	});

	it("splits the main pane for the first agent; that split already is the half cut, so nothing is published", async () => {
		const before = createSplitTree();
		const after = splitPane(before, "pane-1", "horizontal");
		mocks.nativeTaskPaneLayout.mockResolvedValueOnce(before).mockResolvedValue(after);
		await splitExtraAgentPane({ ...launch, mainPaneId: "pane-1", extraPaneIds: [] });

		expect(mocks.splitTaskPaneRaw).toHaveBeenCalledWith(expect.objectContaining({ placement: "right", nativeAnchor: "pane-1" }));
		expect(getPaneRects(after).get("pane-1")).toMatchObject({ x: 0, width: 0.5, height: 1 });
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
	});

	it("splits the last pane downwards for later agents", async () => {
		const single = createSplitTree();
		const first = splitPane(single, "pane-1", "horizontal");
		mocks.nativeTaskPaneLayout.mockResolvedValueOnce(single).mockResolvedValue(first);
		await splitExtraAgentPane({ ...launch, mainPaneId: "pane-1", extraPaneIds: [] });
		mocks.splitTaskPaneRaw.mockClear();
		await splitExtraAgentPane({ ...launch, mainPaneId: "pane-1", extraPaneIds: ["pane-2"] });
		expect(mocks.splitTaskPaneRaw).toHaveBeenCalledWith(expect.objectContaining({ placement: "below", size: "", nativeAnchor: "pane-2" }));
	});

	it("falls back to the active pane when the main pane is not in the layout", async () => {
		mocks.nativeTaskPaneLayout.mockResolvedValue(closePane(splitPane(createSplitTree(), "pane-1", "horizontal"), "pane-1"));
		await splitExtraAgentPane({ ...launch, mainPaneId: "pane-1", extraPaneIds: [] });
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0].nativeAnchor).toBeUndefined();
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
	});

	it("keeps the new pane when the layout cannot be published", async () => {
		const tree = splitPane(createSplitTree(), "pane-1", "horizontal");
		mocks.nativeTaskPaneLayout.mockResolvedValue(tree);
		mocks.setNativeTaskPaneLayout.mockRejectedValue(new Error("gone"));
		await expect(splitExtraAgentPane({ ...launch, mainPaneId: "pane-1", extraPaneIds: ["pane-2"] })).resolves.toEqual({ backend: "native", paneId: "pane-2" });
	});

	it("splits a tree the user rearranged locally and publishes nothing", async () => {
		const first = splitPane(createSplitTree(), "pane-1", "horizontal");
		mocks.nativeTaskPaneLayout.mockResolvedValue(first);
		await splitExtraAgentPane({ ...launch, mainPaneId: "pane-1", extraPaneIds: [] });
		// The user split pane-2 by hand: the tree is no longer the one dev3 published.
		mocks.nativeTaskPaneLayout.mockResolvedValue(splitPane(first, "pane-2", "horizontal"));
		mocks.setNativeTaskPaneLayout.mockClear();
		mocks.splitTaskPaneRaw.mockClear();
		await splitExtraAgentPane({ ...launch, mainPaneId: "pane-1", extraPaneIds: ["pane-2", "pane-3"] });

		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
		expect(mocks.splitTaskPaneRaw.mock.calls[0][0].nativeAnchor).toMatch(/^pane-[23]$/);
	});
});

describe("giveWindowRoom", () => {
	const SMALL = { windowId: "@3", width: 80, height: 24 };

	it("grows a small window to the default terminal size and hands back the restore call", async () => {
		mocks.displayMessage.mockResolvedValue(SMALL);
		const restore = await giveWindowRoom(TASK.id, "dev3");

		expect(mocks.resizeWindow).toHaveBeenCalledWith({ target: "@3", cols: 220, rows: 50, socket: "dev3" });
		expect(mocks.unsetWindowOption).not.toHaveBeenCalled();
		await restore();
		expect(mocks.unsetWindowOption).toHaveBeenCalledWith("@3", "window-size", { socket: "dev3" });
		expect(mocks.resizeWindow.mock.invocationCallOrder[0]).toBeLessThan(mocks.unsetWindowOption.mock.invocationCallOrder[0]);
	});

	it("never shrinks a dimension that is already bigger", async () => {
		mocks.displayMessage.mockResolvedValue({ windowId: "@3", width: 300, height: 24 });
		await giveWindowRoom(TASK.id, "dev3");
		expect(mocks.resizeWindow).toHaveBeenCalledWith(expect.objectContaining({ cols: 300, rows: 50 }));
	});

	it("leaves a window that is big enough alone, and restores nothing", async () => {
		mocks.displayMessage.mockResolvedValue({ windowId: "@3", width: 220, height: 50 });
		const restore = await giveWindowRoom(TASK.id, "dev3");
		await restore();
		expect(mocks.resizeWindow).not.toHaveBeenCalled();
		expect(mocks.unsetWindowOption).not.toHaveBeenCalled();
	});

	it("carries on when tmux refuses the resize, and does not try to restore", async () => {
		mocks.displayMessage.mockResolvedValue(SMALL);
		mocks.resizeWindow.mockRejectedValue(new Error("no server"));
		const restore = await giveWindowRoom(TASK.id, "dev3");
		await restore();
		expect(mocks.unsetWindowOption).not.toHaveBeenCalled();
	});

	it("carries on when the restore fails", async () => {
		mocks.displayMessage.mockResolvedValue(SMALL);
		mocks.unsetWindowOption.mockRejectedValue(new Error("gone"));
		const restore = await giveWindowRoom(TASK.id, "dev3");
		await expect(restore()).resolves.toBeUndefined();
	});
});
