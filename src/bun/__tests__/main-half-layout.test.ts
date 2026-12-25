/**
 * main-half-layout (IO part) — what makes the main agent keep the left half of its
 * window, and when the layout must stay out of the way.
 *
 * What must hold: one `select-layout` per event, and none when the geometry is already
 * right; the layout is remembered per window (tmux) or in the pane set record (native); a window the
 * user rearranged stays manual until only main is left; a zoomed window is re-cut at the
 * next event; a window without a live main pane and every other window are never touched;
 * focus never moves; events of one task run one at a time.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Task } from "../../shared/types";
import { MAIN_HALF_MANUAL, MAIN_HALF_PENDING, parseLayoutCells, planMainHalfLayout, sameSplitShape, type MainHalfArrangement } from "../../shared/main-half-layout";
import { buildMainHalfTree } from "../../shared/split-tree-layouts";
import { closePane, createSplitTree, getPaneRects, listPaneIds, splitPane, type SplitTree } from "../../shared/split-tree";

const mocks = vi.hoisted(() => ({
	listPanes: vi.fn(),
	selectLayout: vi.fn(),
	setWindowOption: vi.fn(),
	unsetWindowOption: vi.fn(),
	swapPanes: vi.fn(),
	toggleZoom: vi.fn(),
	selectPane: vi.fn(),
	selectWindow: vi.fn(),
	getProject: vi.fn(),
	getTask: vi.fn(),
	backend: vi.fn(() => "tmux"),
	nativeTaskPaneLayout: vi.fn(),
	nativeTaskPanesState: vi.fn(),
	setNativeTaskPaneLayout: vi.fn(),
	baselines: new Map<string, unknown>(),
	markerWrites: [] as unknown[],
}));

vi.mock("../tmux", () => ({
	MAIN_HALF_LAYOUT_FORMAT: { formatString: "" },
	TMUX_MAIN_HALF_LAYOUT_OPTION: "@dev3_main_half_layout",
	TMUX_MAIN_HALF_ARRANGEMENT_OPTION: "@dev3_main_half_arrangement",
	taskSessionName: (taskId: string) => `dev3-task-${taskId}`,
	tmux: {
		listPanes: mocks.listPanes,
		selectLayout: mocks.selectLayout,
		setWindowOption: mocks.setWindowOption,
		unsetWindowOption: mocks.unsetWindowOption,
		swapPanes: mocks.swapPanes,
		toggleZoom: mocks.toggleZoom,
		selectPane: mocks.selectPane,
		selectWindow: mocks.selectWindow,
	},
}));
vi.mock("../data", () => ({ getProject: mocks.getProject, getTask: mocks.getTask }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: mocks.backend }));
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
	setNativeMainHalf: async (taskId: string, baseline: unknown) => {
		mocks.markerWrites.push(baseline);
		if (baseline === undefined) mocks.baselines.delete(taskId);
		else mocks.baselines.set(taskId, baseline);
	},
}));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { cycleMainHalfLayout, reapplyMainHalfLayout, withMainHalfLayout, type MainHalfWindow } from "../main-half-layout";

const TASK = { id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", seq: 7, projectId: "p1" } as unknown as Task;
const SOCKET = "dev3";
const W = 332;
const H = 93;
const ids = (count: number) => Array.from({ length: count }, (_, i) => `%${i}`);
const layoutOf = (count: number, width = W, height = H, arrangement?: MainHalfArrangement) => planMainHalfLayout({ width, height, paneIds: ids(count), arrangement })!.layout;

interface WindowOptions {
	stored?: string;
	arrangement?: string;
	zoomed?: boolean;
	active?: boolean;
	windowId?: string;
	/** Pane ids in pane-index order; defaults to the layout's own order. */
	order?: string[];
	/** The window's active pane; defaults to the first one. */
	activePane?: string;
}

/** What `list-panes -s` reports for one window described by its current layout. */
function windowRows(layout: string, options: WindowOptions = {}) {
	const order = options.order ?? [...parseLayoutCells(layout)!.panes.keys()];
	return order.map((paneId, paneIndex) => ({
		windowId: options.windowId ?? "@1",
		windowActive: options.active ?? true,
		paneIndex,
		paneId,
		paneActive: paneId === (options.activePane ?? order[0]),
		zoomed: options.zoomed ?? false,
		stored: options.stored ?? "",
		arrangement: options.arrangement ?? "",
		layout,
	}));
}

/** The cells of the layout `select-layout` was last given. */
function appliedCells() {
	const calls = mocks.selectLayout.mock.calls;
	return parseLayoutCells(calls[calls.length - 1][1] as string)!;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.backend.mockReturnValue("tmux");
	mocks.getProject.mockResolvedValue({ id: "p1" });
	mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ main: true, paneId: "%0" }] } });
	mocks.selectLayout.mockResolvedValue(undefined);
	mocks.setWindowOption.mockResolvedValue(undefined);
	mocks.unsetWindowOption.mockResolvedValue(undefined);
	mocks.swapPanes.mockResolvedValue(undefined);
	mocks.selectPane.mockResolvedValue(undefined);
	mocks.toggleZoom.mockResolvedValue(undefined);
	mocks.setNativeTaskPaneLayout.mockResolvedValue(undefined);
	mocks.nativeTaskPanesState.mockResolvedValue(null);
});

describe("withMainHalfLayout on tmux", () => {
	it("a viewer plus two reviewers: main 166, three rows of 31/30/30, in one select-layout", async () => {
		// The third pane was split off the viewer's half, so the window looks nothing like the target.
		const skewed = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x46,167,0,1,165x23,167,47,3,165x22,167,71,2]}";
		mocks.listPanes.mockResolvedValueOnce(windowRows(layoutOf(2), { stored: layoutOf(2) })).mockResolvedValueOnce(windowRows(skewed, { stored: layoutOf(2), order: ["%0", "%1", "%2", "%3"] }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%3" }));

		expect(mocks.selectLayout).toHaveBeenCalledTimes(1);
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(4), { socket: SOCKET });
		const cells = appliedCells();
		expect(cells.panes.get("%0")).toMatchObject({ width: 166, height: 93 });
		expect(["%1", "%2", "%3"].map((id) => cells.panes.get(id)!.height)).toEqual([31, 30, 30]);
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(4), { socket: SOCKET });
	});

	it("tells the caller where to split so the new pane lands last, and that the window is managed", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { stored: layoutOf(3) }));
		let seen: Parameters<Parameters<typeof withMainHalfLayout>[2]>[0] | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			seen = window;
			return { paneId: "" };
		});

		expect(seen).toMatchObject({ mainAlive: true, managed: true, appendTarget: "%2", mainWindowActive: true });
		expect(seen!.others.map((pane) => [pane.paneId, pane.cols, pane.rows])).toEqual([["%1", 165, 46], ["%2", 165, 46]]);
	});

	it("leaves a window the user rearranged alone, and tells the caller it is not managed", async () => {
		const dragged = "0000,332x93,0,0{150x93,0,0,0,181x93,151,0,1}";
		mocks.listPanes.mockResolvedValue(windowRows(dragged, { stored: layoutOf(2) }));
		let managed: boolean | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			managed = window.managed;
			return { paneId: "%2" };
		});

		expect(managed).toBe(false);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledTimes(1);
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", MAIN_HALF_MANUAL, { socket: SOCKET });
	});

	it("gives the window back to dev3 once only the main pane is left", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,332x93,0,0,0", { stored: MAIN_HALF_MANUAL }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(1), { socket: SOCKET });

		mocks.listPanes.mockResolvedValueOnce(windowRows(layoutOf(1), { stored: layoutOf(1) })).mockResolvedValueOnce(windowRows(layoutOf(2), { stored: layoutOf(1) }));
		let managed: boolean | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			managed = window.managed;
			return { paneId: "%1" };
		});
		expect(managed).toBe(true);
	});

	it("a pane opened in a zoomed window leaves a pending marker instead of touching the layout", async () => {
		mocks.listPanes.mockResolvedValueOnce(windowRows(layoutOf(2), { stored: layoutOf(2), zoomed: true })).mockResolvedValueOnce(windowRows(layoutOf(3), { stored: layoutOf(2), zoomed: true }));
		let seen: MainHalfWindow | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			seen = window;
			return { paneId: "%2" };
		});
		expect(seen).toMatchObject({ managed: false, deferred: true });
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", MAIN_HALF_PENDING, { socket: SOCKET });
	});

	it("when the plan cannot fit, keeps the window managed with a pending marker", async () => {
		// A 120x20 window: 11 right panes leave a row with no cell.
		const small = (count: number) => layoutOf(count, 120, 40).replace(/x40,/g, "x20,");
		mocks.listPanes.mockResolvedValueOnce(windowRows(small(11), { stored: small(11) })).mockResolvedValueOnce(windowRows(small(12), { stored: small(11) }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%11" }));
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", MAIN_HALF_PENDING, { socket: SOCKET });
	});

	it("leaves the layout alone when the new pane landed in another window", async () => {
		const other = windowRows(layoutOf(2), { windowId: "@2", active: false }).map((row, i) => ({ ...row, paneId: `%${20 + i}` }));
		const main = windowRows(layoutOf(2), { stored: layoutOf(2) });
		mocks.listPanes.mockResolvedValue([...main, ...other, { ...other[1], paneId: "%30", paneIndex: 2 }]);
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%30" }));
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
	});

	it("never touches another window of the session", async () => {
		const other = windowRows(layoutOf(4), { windowId: "@2", active: false }).map((row, i) => ({ ...row, paneId: `%${20 + i}` }));
		mocks.listPanes.mockResolvedValue([...windowRows(layoutOf(2), { stored: layoutOf(2) }), ...other]);
		let seen: Parameters<Parameters<typeof withMainHalfLayout>[2]>[0] | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			seen = window;
			return { paneId: "" };
		});
		expect(seen!.others.map((pane) => pane.paneId)).toEqual(["%1"]);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
	});

	it("never changes focus", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { stored: layoutOf(3) }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%3" }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectPane).not.toHaveBeenCalled();
		expect(mocks.selectWindow).not.toHaveBeenCalled();
	});

	it("never fails the operation when tmux cannot be read or the layout cannot be applied", async () => {
		mocks.listPanes.mockRejectedValue(new Error("no server"));
		await expect(withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%1" }))).resolves.toEqual({ paneId: "%1" });

		mocks.listPanes.mockReset();
		const skewed = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x60,167,0,1,165x32,167,61,2]}";
		mocks.listPanes.mockResolvedValueOnce(windowRows(layoutOf(2), { stored: layoutOf(2) })).mockResolvedValueOnce(windowRows(skewed, { stored: layoutOf(2) }));
		mocks.selectLayout.mockRejectedValue(new Error("size mismatch"));
		await expect(withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%2" }))).resolves.toEqual({ paneId: "%2" });
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
	});
});

describe("reapplyMainHalfLayout on tmux", () => {
	it("after a viewer closed: main 166, two reviewers 46 rows each, never a 249-wide right side", async () => {
		const stored = layoutOf(4);
		// %1 (the viewer) closed; its neighbour grew over its rows but the old split was kept.
		const after = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x62,167,0,2,165x30,167,63,3]}";
		mocks.listPanes.mockResolvedValue(windowRows(after, { stored }));
		await reapplyMainHalfLayout(TASK, SOCKET);

		expect(mocks.selectLayout).toHaveBeenCalledTimes(1);
		const cells = appliedCells();
		expect(cells.panes.get("%0")).toMatchObject({ width: 166, height: 93 });
		expect(["%2", "%3"].map((id) => cells.panes.get(id)!)).toMatchObject([{ width: 165, height: 46 }, { width: 165, height: 46 }]);
	});

	it("a removal in a window the user rearranged moves nothing", async () => {
		const preset = "0000,332x93,0,0[332x46,0,0,0,332x46,0,47,2]";
		mocks.listPanes.mockResolvedValue(windowRows(preset, { stored: layoutOf(3) }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledTimes(1);
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", MAIN_HALF_MANUAL, { socket: SOCKET });
	});

	it("serializes the events of one task, in the order they arrived", async () => {
		const events: string[] = [];
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(2), { stored: layoutOf(2) }));
		const first = withMainHalfLayout(TASK, SOCKET, async () => {
			events.push("split:start");
			await gate;
			events.push("split:end");
			return { paneId: "" };
		});
		const second = reapplyMainHalfLayout(TASK, SOCKET).then(() => events.push("reapply"));
		await new Promise((resolve) => setTimeout(resolve, 10));
		expect(events).toEqual(["split:start"]);
		release();
		await Promise.all([first, second]);
		expect(events).toEqual(["split:start", "split:end", "reapply"]);
	});

	it("does not let a failed event block the next one", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(2), { stored: layoutOf(2) }));
		await expect(withMainHalfLayout(TASK, SOCKET, async () => { throw new Error("split failed"); })).rejects.toThrow("split failed");
		await expect(reapplyMainHalfLayout(TASK, SOCKET)).resolves.toBeUndefined();
	});
});

describe("cycleMainHalfLayout on tmux", () => {
	const ARRANGEMENT = "@dev3_main_half_arrangement";
	const evenColumns = "0000,332x93,0,0{110x93,0,0,0,110x93,111,0,1,110x93,222,0,2}";
	/** The window dev3 cut and remembered with `arrangement`. */
	const managed = (count: number, arrangement: MainHalfArrangement, options: WindowOptions = {}) => {
		const stored = layoutOf(count, W, H, arrangement);
		return windowRows(stored, { stored, arrangement, ...options });
	};
	const noWrites = () => {
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
		expect(mocks.swapPanes).not.toHaveBeenCalled();
		expect(mocks.toggleZoom).not.toHaveBeenCalled();
	};

	it("restores the main-half cut with rows when the window left dev3's shape, and manages it again", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(evenColumns, { stored: MAIN_HALF_MANUAL }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("applied");

		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(3), { socket: SOCKET });
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(3), { socket: SOCKET });
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", ARRANGEMENT, "rows", { socket: SOCKET });
		expect(mocks.swapPanes).not.toHaveBeenCalled();
	});

	it("steps a managed window rows -> columns -> grid -> rows without moving focus", async () => {
		for (const [from, to] of [["rows", "columns"], ["columns", "grid"], ["grid", "rows"]] as const) {
			vi.clearAllMocks();
			mocks.listPanes.mockResolvedValue(managed(6, from));
			await expect(cycleMainHalfLayout(TASK, SOCKET), `${from} -> ${to}`).resolves.toBe("applied");
			expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(6, W, H, to), { socket: SOCKET });
			expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", ARRANGEMENT, to, { socket: SOCKET });
			expect(mocks.selectPane).not.toHaveBeenCalled();
		}
	});

	it("moves main to the first place with swap-pane before it cuts, and keeps the others' order", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,332x93,0,0{110x93,0,0,2,110x93,111,0,1,110x93,222,0,0}", { stored: MAIN_HALF_MANUAL, order: ["%2", "%1", "%0"] }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("applied");

		expect(mocks.swapPanes).toHaveBeenCalledWith("%0", "%2", { socket: SOCKET });
		// After the swap the pane order is %0 %1 %2, so the plan for ids %0..%2 is the one tmux must get.
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(3), { socket: SOCKET });
		expect(mocks.swapPanes.mock.invocationCallOrder[0]).toBeLessThan(mocks.selectLayout.mock.invocationCallOrder[0]);
	});

	it("falls back, touching nothing, when the window is too small for the cut", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,100x3,0,0{16x3,0,0,0,16x3,17,0,1,16x3,34,0,2,16x3,51,0,3,16x3,68,0,4,15x3,85,0,5}", { stored: MAIN_HALF_MANUAL }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("fallback");
		noWrites();
	});

	it("falls back when a tmux command fails halfway", async () => {
		mocks.listPanes.mockResolvedValue(managed(6, "rows"));
		mocks.selectLayout.mockRejectedValue(new Error("no space"));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("fallback");
	});
});

describe("native backend", () => {
	const GRID = { cols: 220, rows: 50 };

	/** A native tree already cut into the main-half shape with `count` panes. */
	function applied(count: number): SplitTree {
		let tree = createSplitTree();
		for (let i = 1; i < count; i++) tree = splitPane(tree, listPaneIds(tree)[i - 1], "horizontal");
		return buildMainHalfTree(tree, "pane-1", GRID)!;
	}

	/** What the main pane reports: the window (cols x rows) scaled by the main pane's share of the tree. */
	function reportMain(tree: SplitTree, window: { cols: number; rows: number }) {
		const rect = getPaneRects(tree).get("pane-1")!;
		mocks.nativeTaskPanesState.mockResolvedValue({ panes: [{ paneId: "pane-1", cols: Math.round(window.cols * rect.width), rows: Math.round(window.rows * rect.height) }] });
	}

	beforeEach(() => {
		mocks.backend.mockReturnValue("native");
		mocks.nativeTaskPanesState.mockResolvedValue({ panes: [{ paneId: "pane-1", cols: GRID.cols, rows: GRID.rows }] });
	});

	/** Run one add event against a tree, returning the tree the window has afterwards. */
	async function addTo(before: SplitTree, after: SplitTree, taskId: string): Promise<SplitTree> {
		mocks.nativeTaskPaneLayout.mockResolvedValueOnce(before).mockResolvedValue(after);
		mocks.setNativeTaskPaneLayout.mockClear();
		await withMainHalfLayout({ ...TASK, id: taskId }, SOCKET, async () => ({ paneId: "pane-9" }));
		return mocks.setNativeTaskPaneLayout.mock.calls[0]?.[1] ?? after;
	}

	it("puts main on the left half and the rest as even rows after a split", async () => {
		const single = createSplitTree();
		const two = await addTo(single, splitPane(single, "pane-1", "horizontal"), "native-1");
		reportMain(two, GRID);
		const published = await addTo(two, splitPane(two, "pane-2", "horizontal"), "native-1");

		const rects = getPaneRects(published);
		expect(rects.get("pane-1")).toMatchObject({ x: 0, width: 0.5, height: 1 });
		expect(rects.get("pane-2")!.height).toBeCloseTo(0.5, 9);
		expect(rects.get("pane-3")!.height).toBeCloseTo(0.5, 9);
	});

	it("leaves a tree the user rearranged alone, and keeps leaving it alone", async () => {
		const first = applied(3);
		await addTo(createSplitTree(), first, "native-3");
		const dragged = splitPane(first, "pane-2", "horizontal");
		mocks.nativeTaskPaneLayout.mockResolvedValue(dragged);
		mocks.setNativeTaskPaneLayout.mockClear();
		let managed: boolean | undefined;
		await withMainHalfLayout({ ...TASK, id: "native-3" }, SOCKET, async (window) => {
			managed = window.managed;
			return { paneId: "pane-9" };
		});
		expect(managed).toBe(false);

		// The hand split closes and the tree is again the one dev3 cut: still the user's.
		mocks.nativeTaskPaneLayout.mockResolvedValue(first);
		await reapplyMainHalfLayout({ ...TASK, id: "native-3" }, SOCKET);
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();

		// Back to main alone: dev3 takes the window again.
		mocks.nativeTaskPaneLayout.mockResolvedValue(createSplitTree());
		await reapplyMainHalfLayout({ ...TASK, id: "native-3" }, SOCKET);
		const single = createSplitTree();
		const sideBySide = splitPane(splitPane(single, "pane-1", "horizontal"), "pane-2", "horizontal");
		await addTo(single, sideBySide, "native-3");
		expect(mocks.setNativeTaskPaneLayout).toHaveBeenCalledTimes(1);
	});

	it("re-cuts after a pane closed, since closing collapses the parent split", async () => {
		const first = applied(4);
		await addTo(createSplitTree(), first, "native-4");
		mocks.nativeTaskPaneLayout.mockResolvedValue(closePane(first, "pane-3"));
		mocks.setNativeTaskPaneLayout.mockClear();
		await reapplyMainHalfLayout({ ...TASK, id: "native-4" }, SOCKET);

		const published = mocks.setNativeTaskPaneLayout.mock.calls[0][1] as SplitTree;
		expect(getPaneRects(published).get("pane-2")!.height).toBeCloseTo(0.5, 9);
	});

	it("never touches tmux", async () => {
		mocks.nativeTaskPaneLayout.mockResolvedValue(applied(3));
		await reapplyMainHalfLayout({ ...TASK, id: "native-6" }, SOCKET);
		expect(mocks.listPanes).not.toHaveBeenCalled();
	});
	describe("cycleMainHalfLayout", () => {
		const columnsOf = (tree: SplitTree) => new Set([...getPaneRects(tree)].filter(([id]) => id !== "pane-1").map(([, rect]) => rect.x)).size;
		const baselineOf = (taskId: string) => mocks.baselines.get(taskId) as { arrangement?: string } | string | undefined;
		const published = () => mocks.setNativeTaskPaneLayout.mock.calls[mocks.setNativeTaskPaneLayout.mock.calls.length - 1][1] as SplitTree;

		/** A window dev3 cut with `count` panes, as it looks once the main pane has reported. */
		async function cutWindow(taskId: string, count: number) {
			const tree = applied(count);
			await addTo(createSplitTree(), tree, taskId);
			reportMain(tree, GRID);
			mocks.nativeTaskPaneLayout.mockResolvedValue(tree);
			mocks.setNativeTaskPaneLayout.mockClear();
			return tree;
		}

		it("steps a managed window to the next arrangement, skipping one that cuts the same cells", async () => {
			const tree = await cutWindow("native-c2", 3);
			await expect(cycleMainHalfLayout({ ...TASK, id: "native-c2" }, SOCKET)).resolves.toBe("applied");
			expect(sameSplitShape(published(), buildMainHalfTree(tree, "pane-1", GRID, "columns")!)).toBe(true);
			expect(columnsOf(published())).toBe(2);
			expect(baselineOf("native-c2")).toMatchObject({ arrangement: "columns" });

			// Two other panes: grid is columns again, so the next click goes back to rows.
			mocks.nativeTaskPaneLayout.mockResolvedValue(published());
			await expect(cycleMainHalfLayout({ ...TASK, id: "native-c2" }, SOCKET)).resolves.toBe("applied");
			expect(columnsOf(published())).toBe(1);
			expect(baselineOf("native-c2")).toMatchObject({ arrangement: "rows" });
		});

		it("a click on a manual window restores rows, in one write that is allowed to replace the manual marker", async () => {
			const tree = await cutWindow("native-c8", 3);
			await cycleMainHalfLayout({ ...TASK, id: "native-c8" }, SOCKET);
			mocks.nativeTaskPaneLayout.mockResolvedValue(published());
			mocks.baselines.set("native-c8", MAIN_HALF_MANUAL);
			mocks.setNativeTaskPaneLayout.mockClear();

			await expect(cycleMainHalfLayout({ ...TASK, id: "native-c8" }, SOCKET)).resolves.toBe("applied");
			expect(mocks.setNativeTaskPaneLayout).toHaveBeenCalledTimes(1);
			expect(mocks.setNativeTaskPaneLayout.mock.calls[0][2]).toMatchObject({ replaceManual: true, mainHalf: { arrangement: "rows" } });
			expect(sameSplitShape(published(), buildMainHalfTree(tree, "pane-1", GRID, "rows")!)).toBe(true);
			expect(baselineOf("native-c8")).toMatchObject({ arrangement: "rows" });
		});
	});
});
