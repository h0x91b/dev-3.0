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

import { appendTargetFor, cycleMainHalfLayout, mainWindowId, markTmuxMainHalfManual, readMainHalfWindow, reapplyMainHalfLayout, withMainHalfLayout, type MainHalfWindow } from "../main-half-layout";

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
	it("main + the first viewer: tmux's own split is already the layout, so only the stored option is written", async () => {
		mocks.listPanes.mockResolvedValueOnce(windowRows(layoutOf(1))).mockResolvedValueOnce(windowRows(layoutOf(2)));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%1" }));

		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(2), { socket: SOCKET });
	});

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

	it("does nothing after an operation that opened no pane", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(2), { stored: layoutOf(2) }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "" }));
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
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

	it("remembers a window dev3 never cut, with several panes, as manual and leaves it alone", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3)));
		let managed: boolean | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			managed = window.managed;
			return { paneId: "%3" };
		});
		expect(managed).toBe(false);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", MAIN_HALF_MANUAL, { socket: SOCKET });
	});

	it("keeps a manual window manual even when its panes look exactly as dev3 would cut them", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { stored: MAIN_HALF_MANUAL }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%3" }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
	});

	it("stays manual through later events once the user split a pane by hand", async () => {
		// main + A is managed; the user splits A by hand (%2 is unknown to the stored layout).
		const handSplit = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x46,167,0,1,165x46,167,47,2]}";
		mocks.listPanes.mockResolvedValue(windowRows(handSplit, { stored: layoutOf(2) }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%3" }));
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", MAIN_HALF_MANUAL, { socket: SOCKET });

		// Git opens and closes, the hand split closes: the window now looks like main + A + Git as dev3 would cut it.
		mocks.setWindowOption.mockClear();
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { stored: MAIN_HALF_MANUAL }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%4" }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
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

	it("re-cuts a pending window at the next event, whatever its panes look like now", async () => {
		const afterSplit = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x60,167,0,1,165x32,167,61,2]}";
		mocks.listPanes.mockResolvedValue(windowRows(afterSplit, { stored: MAIN_HALF_PENDING }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(3), { socket: SOCKET });
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(3), { socket: SOCKET });
	});

	it("never turns a manual window into a pending one", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { stored: MAIN_HALF_MANUAL, zoomed: true }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%3" }));
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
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

	it("does nothing when the main pane is gone, and says so", async () => {
		mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ main: true, paneId: "%9" }] } });
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3)));
		let alive: boolean | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			alive = window.mainAlive;
			return { paneId: "%3" };
		});
		expect(alive).toBe(false);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
	});

	it("names the window of the main pane", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(2), { stored: layoutOf(2), windowId: "@7" }));
		await expect(mainWindowId(TASK, SOCKET)).resolves.toBe("@7");
		await expect(readMainHalfWindow(TASK, SOCKET)).resolves.toMatchObject({ managed: true, size: { cols: W, rows: H } });
	});

	it("treats a main pane that is not the lowest pane index as unmanaged", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { order: ["%1", "%0", "%2"] }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%3" }));
		expect(mocks.selectLayout).not.toHaveBeenCalled();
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

	it("uses the main pane the caller names over the saved task's", async () => {
		mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ main: true, paneId: "%0" }] } });
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(2)));
		let alive: boolean | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			alive = window.mainAlive;
			return { paneId: "" };
		}, { mainPaneId: "%7" });
		expect(alive).toBe(false);
		expect(mocks.getTask).not.toHaveBeenCalled();
	});

	it("takes a lone surviving agent as the main pane", async () => {
		mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ main: false, paneId: "%0", agentId: "a" }] } });
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(2)));
		let alive: boolean | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			alive = window.mainAlive;
			return { paneId: "" };
		});
		expect(alive).toBe(true);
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

	it("a main pane dragged wider while every pane stands is manual", async () => {
		const dragged = "0000,332x93,0,0{249x93,0,0,0,82x93,250,0[82x46,250,0,1,82x46,250,47,2]}";
		mocks.listPanes.mockResolvedValue(windowRows(dragged, { stored: layoutOf(3) }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
	});

	it("only main left: the window is full width already, the stored option is refreshed", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,332x93,0,0,0", { stored: layoutOf(3) }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(1), { socket: SOCKET });
	});

	it("auto layout resumes once only main is left, even after a manual change", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,332x93,0,0,0", { stored: "0000,332x93,0,0{100x93,0,0,0,231x93,101,0,1}" }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(1), { socket: SOCKET });
	});

	it("a removal in a window the user rearranged moves nothing", async () => {
		const preset = "0000,332x93,0,0[332x46,0,0,0,332x46,0,47,2]";
		mocks.listPanes.mockResolvedValue(windowRows(preset, { stored: layoutOf(3) }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledTimes(1);
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", MAIN_HALF_MANUAL, { socket: SOCKET });
	});

	it("after a width change that gave one column all the delta (a wake), re-cuts the columns evenly", async () => {
		const stored = layoutOf(7, 220, 50);
		const resized = "0000,240x50,0,0{120x50,0,0,0,119x50,121,0{64x50,121,0[64x16,121,0,1,64x16,121,17,2,64x16,121,34,3],54x50,186,0[54x16,186,0,4,54x16,186,17,5,54x16,186,34,6]}}";
		mocks.listPanes.mockResolvedValue(windowRows(resized, { stored }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(7, 240, 50), { socket: SOCKET });
	});

	it("a layout change the user made through dev3 keeps the window manual, so a later close does not re-cut it", async () => {
		const stored = layoutOf(3);
		mocks.listPanes.mockResolvedValue(windowRows(stored, { stored }));
		await markTmuxMainHalfManual(TASK, SOCKET);
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", MAIN_HALF_MANUAL, { socket: SOCKET });

		// split-then-close: the hand split is gone again and the window looks like dev3's cut, but it stays the user's
		mocks.setWindowOption.mockClear();
		mocks.listPanes.mockResolvedValue(windowRows(stored, { stored: MAIN_HALF_MANUAL }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
	});

	it("marking leaves a window the user is not looking at, and one already marked, alone", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { stored: layoutOf(3), active: false }));
		await markTmuxMainHalfManual(TASK, SOCKET);
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { stored: MAIN_HALF_MANUAL }));
		await markTmuxMainHalfManual(TASK, SOCKET);
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
	});

	it("marking never throws", async () => {
		mocks.listPanes.mockRejectedValue(new Error("no server"));
		await expect(markTmuxMainHalfManual(TASK, SOCKET)).resolves.toBeUndefined();
	});

	it("reapply uses the main pane the caller knows when the saved task has none yet", async () => {
		mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [] } });
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(2), { stored: MAIN_HALF_PENDING }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.setWindowOption).not.toHaveBeenCalled();

		await reapplyMainHalfLayout(TASK, SOCKET, undefined, { mainPaneId: "%0" });
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(2), { socket: SOCKET });
	});

	it("a window resized proportionally is still managed", async () => {
		const stored = layoutOf(4);
		const resized = layoutOf(4, 300, 80);
		mocks.listPanes.mockResolvedValue(windowRows(resized, { stored }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		// Already the right shape at the new size: only the stored option moves on.
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", resized, { socket: SOCKET });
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

	it("restores with rows even when the window remembered another arrangement", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(evenColumns, { stored: layoutOf(3, W, H, "columns"), arrangement: "columns" }));
		await cycleMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(3), { socket: SOCKET });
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

	it("skips an arrangement that cuts the same cells: with two others it alternates rows and columns", async () => {
		mocks.listPanes.mockResolvedValue(managed(3, "columns"));
		await cycleMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(3, W, H, "rows"), { socket: SOCKET });

		mocks.listPanes.mockResolvedValue(managed(3, "rows"));
		await cycleMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).toHaveBeenLastCalledWith("@1", layoutOf(3, W, H, "columns"), { socket: SOCKET });
	});

	it("re-applies the remembered arrangement when every arrangement cuts alike but the screen shows another cut", async () => {
		// Resized window: same topology as the stored cut, cells not the plan's (120/79 instead of 100/99).
		const stale = "0000,200x50,0,0{120x50,0,0,0,79x50,121,0,1}";
		mocks.listPanes.mockResolvedValue(windowRows(stale, { stored: layoutOf(2), arrangement: "rows" }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("applied");
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(2, 200, 50), { socket: SOCKET });
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", ARRANGEMENT, "rows", { socket: SOCKET });
	});

	it("stays unchanged when every arrangement cuts alike and the screen already shows the cut", async () => {
		mocks.listPanes.mockResolvedValue(managed(2, "rows"));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("unchanged");
		noWrites();
	});

	it("compares candidates with what the screen shows: another remembered arrangement on screen is re-applied", async () => {
		// Six others cut as columns on screen, but the window remembers rows: the click puts the remembered rows back.
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(6, W, H, "columns"), { stored: layoutOf(6, W, H, "columns"), arrangement: "rows" }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("applied");
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(6, W, H, "rows"), { socket: SOCKET });
	});

	it("keeps the focused pane focused even when a later step fails, and falls back", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,332x93,0,0{110x93,0,0,2,110x93,111,0,1,110x93,222,0,0}", { stored: MAIN_HALF_MANUAL, order: ["%2", "%1", "%0"], activePane: "%2" }));
		mocks.selectLayout.mockRejectedValue(new Error("select-layout failed"));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("fallback");
		expect(mocks.selectPane).toHaveBeenCalledWith("%2", { socket: SOCKET });
	});

	it("unzooms a zoomed window even when nothing else would change", async () => {
		mocks.listPanes.mockResolvedValue(managed(2, "rows", { zoomed: true }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("applied");
		expect(mocks.toggleZoom).toHaveBeenCalledWith("@1", { socket: SOCKET });
	});

	it("does nothing when there is one other pane or none", async () => {
		for (const count of [1, 2]) {
			mocks.listPanes.mockResolvedValue(managed(count, "rows"));
			await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("unchanged");
		}
		noWrites();
	});

	it("moves main to the first place with swap-pane before it cuts, and keeps the others' order", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,332x93,0,0{110x93,0,0,2,110x93,111,0,1,110x93,222,0,0}", { stored: MAIN_HALF_MANUAL, order: ["%2", "%1", "%0"] }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("applied");

		expect(mocks.swapPanes).toHaveBeenCalledWith("%0", "%2", { socket: SOCKET });
		// After the swap the pane order is %0 %1 %2, so the plan for ids %0..%2 is the one tmux must get.
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(3), { socket: SOCKET });
		expect(mocks.swapPanes.mock.invocationCallOrder[0]).toBeLessThan(mocks.selectLayout.mock.invocationCallOrder[0]);
	});

	it("keeps the focused pane focused after the swap, which hands the first pane's focus to main", async () => {
		const swapped = (activePane: string) => windowRows("0000,332x93,0,0{110x93,0,0,2,110x93,111,0,1,110x93,222,0,0}", { stored: MAIN_HALF_MANUAL, order: ["%2", "%1", "%0"], activePane });
		mocks.listPanes.mockResolvedValue(swapped("%2"));
		await cycleMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectPane).toHaveBeenCalledWith("%2", { socket: SOCKET });
		expect(mocks.selectPane.mock.invocationCallOrder[0]).toBeGreaterThan(mocks.swapPanes.mock.invocationCallOrder[0]);

		vi.clearAllMocks();
		mocks.listPanes.mockResolvedValue(swapped("%0"));
		await cycleMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectPane).not.toHaveBeenCalled();

		// A third pane keeps its own focus through the swap; selecting it again could undo a change made meanwhile.
		vi.clearAllMocks();
		mocks.listPanes.mockResolvedValue(swapped("%1"));
		await cycleMainHalfLayout(TASK, SOCKET);
		expect(mocks.swapPanes).toHaveBeenCalled();
		expect(mocks.selectPane).not.toHaveBeenCalled();
	});

	it("does not touch focus when no swap is needed", async () => {
		mocks.listPanes.mockResolvedValue(managed(6, "rows", { activePane: "%3" }));
		await cycleMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectPane).not.toHaveBeenCalled();
	});

	it("swaps main even when the window looked managed but main is not first", async () => {
		mocks.listPanes.mockResolvedValue(managed(4, "rows", { order: ["%1", "%0", "%2", "%3"] }));
		await cycleMainHalfLayout(TASK, SOCKET);
		expect(mocks.swapPanes).toHaveBeenCalledWith("%0", "%1", { socket: SOCKET });
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", ARRANGEMENT, "rows", { socket: SOCKET });
		expect(mocks.selectPane).toHaveBeenCalledWith("%1", { socket: SOCKET });
	});

	it("unzooms a zoomed window before it lays it out", async () => {
		mocks.listPanes.mockResolvedValue(managed(6, "rows", { zoomed: true }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("applied");
		expect(mocks.toggleZoom).toHaveBeenCalledWith("@1", { socket: SOCKET });
		expect(mocks.toggleZoom.mock.invocationCallOrder[0]).toBeLessThan(mocks.selectLayout.mock.invocationCallOrder[0]);
	});

	it("applies the remembered arrangement, not the next one, while a pane waits as pending", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(6, W, H, "columns"), { stored: MAIN_HALF_PENDING, arrangement: "columns", zoomed: true }));
		await cycleMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(6, W, H, "columns"), { socket: SOCKET });
	});

	it("falls back, touching nothing, when the window is too small for the cut", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,100x3,0,0{16x3,0,0,0,16x3,17,0,1,16x3,34,0,2,16x3,51,0,3,16x3,68,0,4,15x3,85,0,5}", { stored: MAIN_HALF_MANUAL }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("fallback");
		noWrites();
	});

	it("falls back when the active window is not the one with the main pane", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { stored: layoutOf(3), active: false }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("fallback");
		noWrites();
	});

	it("falls back when the task has no main pane, or it is gone from the session", async () => {
		mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [] } });
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { stored: layoutOf(3) }));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("fallback");

		mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ main: true, paneId: "%9" }] } });
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("fallback");
		noWrites();
	});

	it("falls back when a tmux command fails halfway", async () => {
		mocks.listPanes.mockResolvedValue(managed(6, "rows"));
		mocks.selectLayout.mockRejectedValue(new Error("no space"));
		await expect(cycleMainHalfLayout(TASK, SOCKET)).resolves.toBe("fallback");
	});

	it("a pane opened afterwards is cut in the remembered arrangement", async () => {
		const skewed = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x46,167,0,1,165x23,167,47,3,165x22,167,71,2]}";
		const before = managed(3, "columns");
		mocks.listPanes.mockResolvedValueOnce(before).mockResolvedValueOnce(windowRows(skewed, { stored: before[0].stored, arrangement: "columns", order: ids(4) }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%3" }));
		expect(mocks.selectLayout).toHaveBeenCalledWith("@1", layoutOf(4, W, H, "columns"), { socket: SOCKET });
	});

	it("a pane that closed is cut in the remembered arrangement too", async () => {
		// Seven panes in a grid, the last one closed: tmux gave its room to the pane before it, which is the grid of six.
		const closed = layoutOf(6, W, H, "grid");
		mocks.listPanes.mockResolvedValue(windowRows(closed, { stored: layoutOf(7, W, H, "grid"), arrangement: "grid" }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", closed, { socket: SOCKET });
	});

	it("a window that becomes manual forgets its arrangement, wherever that is noticed", async () => {
		mocks.listPanes.mockResolvedValue(managed(3, "columns"));
		await markTmuxMainHalfManual(TASK, SOCKET);
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", MAIN_HALF_MANUAL, { socket: SOCKET });
		expect(mocks.unsetWindowOption).toHaveBeenCalledWith("@1", ARRANGEMENT, { socket: SOCKET });
		// The arrangement goes first: a failure in between must not leave a manual window that still claims an arrangement.
		expect(mocks.unsetWindowOption.mock.invocationCallOrder[0]).toBeLessThan(mocks.setWindowOption.mock.invocationCallOrder[0]);

		vi.clearAllMocks();
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { arrangement: "columns" }));
		await readMainHalfWindow(TASK, SOCKET);
		expect(mocks.unsetWindowOption).toHaveBeenCalledWith("@1", ARRANGEMENT, { socket: SOCKET });
	});
});

describe("appendTargetFor", () => {
	const window: MainHalfWindow = { mainAlive: true, managed: true, deferred: false, appendTarget: "%5", mainWindowActive: true, paneIds: [], others: [], size: null, arrangement: "rows", native: null };

	it("aims an unspecific split at the end of a managed window the user is looking at", () => {
		expect(appendTargetFor(window)).toBe("%5");
	});

	it("leaves the split where it would have gone when the window is not managed or not in view", () => {
		expect(appendTargetFor({ ...window, managed: false })).toBeUndefined();
		expect(appendTargetFor({ ...window, mainWindowActive: false })).toBeUndefined();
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

	it.each(["vertical", "horizontal"] as const)("skips automatic writes when a manual %s split lands before apply", async (orientation) => {
		const single = createSplitTree();
		mocks.nativeTaskPaneLayout.mockResolvedValueOnce(single).mockResolvedValue(splitPane(single, "pane-1", orientation));
		await withMainHalfLayout(TASK, SOCKET, async () => {
			mocks.baselines.set(TASK.id, "manual");
			return { paneId: "pane-2" };
		});
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
		expect(mocks.baselines.get(TASK.id)).toBe("manual");
	});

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

	it("reads the window before the split, from the main pane's share at that time", async () => {
		const single = createSplitTree();
		const after = [...Array(13).keys()].slice(2).reduce((tree, i) => splitPane(tree, i === 2 ? "pane-1" : `pane-${i - 1}`, "vertical"), splitPane(single, "pane-1", "horizontal"));
		const published = await addTo(single, after, "native-2");
		// 12 right panes on 50 rows would be 4 tall: two columns.
		const columns = new Set(listPaneIds(published).filter((id) => id !== "pane-1").map((id) => getPaneRects(published).get(id)!.x));
		expect(columns.size).toBe(2);
	});

	it("does not publish a tree that already has the right shape", async () => {
		const single = createSplitTree();
		const two = await addTo(single, splitPane(single, "pane-1", "horizontal"), "native-8");
		reportMain(two, GRID);
		mocks.nativeTaskPaneLayout.mockResolvedValue(two);
		mocks.setNativeTaskPaneLayout.mockClear();
		await reapplyMainHalfLayout({ ...TASK, id: "native-8" }, SOCKET);
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
	});

	it("reads a new window size when the main pane reports a different one", async () => {
		// 180x24 with two right panes: one column.
		const task = "native-9";
		const single = createSplitTree();
		mocks.nativeTaskPanesState.mockResolvedValue({ panes: [{ paneId: "pane-1", cols: 180, rows: 24 }] });
		const two = await addTo(single, splitPane(single, "pane-1", "horizontal"), task);
		reportMain(two, { cols: 180, rows: 24 });
		const three = await addTo(two, splitPane(two, "pane-2", "horizontal"), task);
		expect(new Set([...getPaneRects(three)].filter(([id]) => id !== "pane-1").map(([, rect]) => rect.x)).size).toBe(1);

		// The window shrinks to 180x20 (PTY resize): three right rows would be 6 tall, so two columns.
		reportMain(three, { cols: 180, rows: 20 });
		const four = await addTo(three, splitPane(three, "pane-3", "horizontal"), task);
		expect(new Set([...getPaneRects(four)].filter(([id]) => id !== "pane-1").map(([, rect]) => rect.x)).size).toBe(2);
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

	it("treats several panes with no remembered tree as the user's own", async () => {
		mocks.nativeTaskPaneLayout.mockResolvedValue(applied(3));
		await reapplyMainHalfLayout({ ...TASK, id: "native-7" }, SOCKET);
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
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

	it("evens three rows into two when the bottom pane exits", async () => {
		const first = applied(4);
		await addTo(createSplitTree(), first, "native-10");
		// The exited pane's parent split collapsed on read: the row above it took its room.
		mocks.nativeTaskPaneLayout.mockResolvedValue(closePane(first, "pane-4"));
		mocks.setNativeTaskPaneLayout.mockClear();
		await reapplyMainHalfLayout({ ...TASK, id: "native-10" }, SOCKET);

		const published = mocks.setNativeTaskPaneLayout.mock.calls[0][1] as SplitTree;
		const rects = getPaneRects(published);
		expect(["pane-2", "pane-3"].map((id) => rects.get(id)!.height)).toEqual([0.5, 0.5]);
	});

	it("waits with a pending marker while zoomed, then re-cuts at the next event", async () => {
		const first = applied(3);
		await addTo(createSplitTree(), first, "native-5");
		const zoomed = { ...splitPane(first, "pane-3", "horizontal"), zoomedPaneId: "pane-2" };
		mocks.nativeTaskPaneLayout.mockResolvedValueOnce({ ...first, zoomedPaneId: "pane-2" }).mockResolvedValue(zoomed);
		mocks.setNativeTaskPaneLayout.mockClear();
		await withMainHalfLayout({ ...TASK, id: "native-5" }, SOCKET, async () => ({ paneId: "pane-4" }));
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();

		mocks.nativeTaskPaneLayout.mockResolvedValue({ ...zoomed, zoomedPaneId: null });
		await reapplyMainHalfLayout({ ...TASK, id: "native-5" }, SOCKET);
		expect(mocks.setNativeTaskPaneLayout).toHaveBeenCalledTimes(1);
	});

	it("measures the window from the whole window when the main pane is zoomed", async () => {
		const first = applied(3);
		await addTo(createSplitTree(), first, "native-12");
		// Zoomed, main fills the window and reports all of it; its half share must not double the grid.
		mocks.nativeTaskPaneLayout.mockResolvedValue({ ...first, zoomedPaneId: "pane-1" });
		mocks.nativeTaskPanesState.mockResolvedValue({ panes: [{ paneId: "pane-1", cols: 240, rows: 50 }] });
		const window = await readMainHalfWindow({ ...TASK, id: "native-12" }, SOCKET);
		expect(window.size).toEqual({ cols: 240, rows: 50 });
		expect(window.deferred).toBe(true);
	});

	it("keeps a window the user reshaped through dev3 manual, even when it looks like dev3's cut again", async () => {
		const first = applied(4);
		mocks.baselines.set("native-13", MAIN_HALF_MANUAL);
		mocks.nativeTaskPaneLayout.mockResolvedValue(closePane(first, "pane-3"));
		mocks.setNativeTaskPaneLayout.mockClear();
		await reapplyMainHalfLayout({ ...TASK, id: "native-13" }, SOCKET);
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
	});

	it("keeps the remembered grid when the last right pane closes and main still reports its half width", async () => {
		const first = applied(2);
		await addTo(createSplitTree(), first, "native-14");
		reportMain(first, GRID);
		mocks.nativeTaskPaneLayout.mockResolvedValue(first);
		await reapplyMainHalfLayout({ ...TASK, id: "native-14" }, SOCKET);

		// The close is not reported yet: main still has half the window, in a tree where it is alone.
		mocks.nativeTaskPaneLayout.mockResolvedValue(createSplitTree());
		const window = await readMainHalfWindow({ ...TASK, id: "native-14" }, SOCKET);
		expect(window.size).toEqual(GRID);
	});

	it("drops a manual marker once main is alone, so the next pane set starts managed", async () => {
		mocks.baselines.set("native-15", "manual");
		mocks.nativeTaskPaneLayout.mockResolvedValue(createSplitTree());
		await expect(readMainHalfWindow({ ...TASK, id: "native-15" }, SOCKET)).resolves.toMatchObject({ managed: true });
		expect(mocks.baselines.has("native-15")).toBe(false);
	});

	it("keeps a pending marker and its arrangement once main is alone, so the next pane is cut the same way", async () => {
		mocks.baselines.set("native-16", { pending: true, arrangement: "columns" });
		mocks.nativeTaskPaneLayout.mockResolvedValue(createSplitTree());
		await expect(readMainHalfWindow({ ...TASK, id: "native-16" }, SOCKET)).resolves.toMatchObject({ managed: true, arrangement: "columns" });
		expect(mocks.baselines.get("native-16")).toEqual({ pending: true, arrangement: "columns" });

		let tree = createSplitTree();
		for (let i = 1; i < 4; i++) tree = splitPane(tree, listPaneIds(tree)[i - 1], "horizontal");
		const cut = await addTo(createSplitTree(), tree, "native-16");
		// Three other panes as rows would be one column; as columns they take two.
		expect(new Set([...getPaneRects(cut)].filter(([id]) => id !== "pane-1").map(([, rect]) => rect.x)).size).toBe(2);
		expect(mocks.baselines.get("native-16")).toMatchObject({ arrangement: "columns" });
	});

	it("does nothing when the main pane is gone", async () => {
		mocks.nativeTaskPaneLayout.mockResolvedValue(closePane(applied(3), "pane-1"));
		await reapplyMainHalfLayout({ ...TASK, id: "native-11" }, SOCKET);
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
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

		it("restores the main-half cut with rows when the user rearranged the window", async () => {
			const tree = splitPane(splitPane(createSplitTree(), "pane-1", "horizontal"), "pane-2", "vertical");
			reportMain(tree, GRID);
			mocks.nativeTaskPaneLayout.mockResolvedValue(tree);
			await expect(cycleMainHalfLayout({ ...TASK, id: "native-c1" }, SOCKET)).resolves.toBe("applied");

			expect(sameSplitShape(published(), buildMainHalfTree(tree, "pane-1", GRID, "rows")!)).toBe(true);
			expect(baselineOf("native-c1")).toMatchObject({ arrangement: "rows" });
		});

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

		/** `count` panes cut for `grid`, remembered as cut for a main pane that reported `reportedAt`. */
		function cutFor(taskId: string, count: number, grid: { cols: number; rows: number }, arrangement: "rows" | "columns" = "rows") {
			let tree = createSplitTree();
			for (let i = 1; i < count; i++) tree = splitPane(tree, listPaneIds(tree)[i - 1], "horizontal");
			const cut = buildMainHalfTree(tree, "pane-1", grid, arrangement)!;
			mocks.baselines.set(taskId, { tree: cut, grid, reported: { cols: grid.cols / 2, rows: grid.rows }, arrangement });
			reportMain(cut, GRID);
			mocks.nativeTaskPaneLayout.mockResolvedValue(cut);
			mocks.setNativeTaskPaneLayout.mockClear();
			return cut;
		}

		it("re-applies the remembered arrangement when every arrangement cuts alike but the screen shows another cut", async () => {
			// Seven others: two columns on the 220x50 window in every arrangement, one column on the 100x50 one it was cut for.
			cutFor("native-c9", 8, { cols: 100, rows: 50 });
			await expect(cycleMainHalfLayout({ ...TASK, id: "native-c9" }, SOCKET)).resolves.toBe("applied");
			expect(columnsOf(published())).toBe(2);
			expect(baselineOf("native-c9")).toMatchObject({ arrangement: "rows" });
		});

		it("stays unchanged when every arrangement cuts alike and the screen already shows the cut", async () => {
			cutFor("native-c10", 8, GRID);
			await expect(cycleMainHalfLayout({ ...TASK, id: "native-c10" }, SOCKET)).resolves.toBe("unchanged");
			expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
		});

		it("does nothing with one other pane", async () => {
			await cutWindow("native-c3", 2);
			await expect(cycleMainHalfLayout({ ...TASK, id: "native-c3" }, SOCKET)).resolves.toBe("unchanged");
			expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
		});

		it("unzooms and keeps the focused pane", async () => {
			const tree = await cutWindow("native-c4", 4);
			mocks.nativeTaskPaneLayout.mockResolvedValue({ ...tree, zoomedPaneId: "pane-3", activePaneId: "pane-3" });
			await expect(cycleMainHalfLayout({ ...TASK, id: "native-c4" }, SOCKET)).resolves.toBe("applied");
			expect(published()).toMatchObject({ zoomedPaneId: null, activePaneId: "pane-3" });
		});

		it("falls back when the window is too small for the cut", async () => {
			const tree = [2, 3, 4, 5, 6].reduce((acc, id) => splitPane(acc, `pane-${id - 1}`, "horizontal"), createSplitTree());
			mocks.nativeTaskPanesState.mockResolvedValue({ panes: [{ paneId: "pane-1", cols: 2, rows: 2 }] });
			mocks.nativeTaskPaneLayout.mockResolvedValue(tree);
			await expect(cycleMainHalfLayout({ ...TASK, id: "native-c5" }, SOCKET)).resolves.toBe("fallback");
			expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
		});

		it("falls back when there is no main pane", async () => {
			mocks.nativeTaskPaneLayout.mockResolvedValue(closePane(applied(3), "pane-1"));
			await expect(cycleMainHalfLayout({ ...TASK, id: "native-c6" }, SOCKET)).resolves.toBe("fallback");
			expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
		});

		it("a pane opened afterwards is cut in the remembered arrangement", async () => {
			await cutWindow("native-c7", 3);
			await cycleMainHalfLayout({ ...TASK, id: "native-c7" }, SOCKET);
			const columns = published();
			reportMain(columns, GRID);
			const added = await addTo(columns, splitPane(columns, "pane-3", "horizontal"), "native-c7");
			// Three others as rows would be one column; as columns they take the two that fit.
			expect(columnsOf(added)).toBe(2);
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

		it("keeps the remembered arrangement through a pending marker, and the next click uses it", async () => {
			await cutWindow("native-c12", 4);
			await cycleMainHalfLayout({ ...TASK, id: "native-c12" }, SOCKET);
			const columns = published();
			expect(baselineOf("native-c12")).toMatchObject({ arrangement: "columns" });

			// A pane opens while zoomed: nothing is cut, the marker stays pending but remembers the columns.
			const zoomed = { ...splitPane(columns, "pane-4", "horizontal"), zoomedPaneId: "pane-2" };
			mocks.nativeTaskPaneLayout.mockResolvedValueOnce({ ...columns, zoomedPaneId: "pane-2" }).mockResolvedValue(zoomed);
			mocks.setNativeTaskPaneLayout.mockClear();
			await withMainHalfLayout({ ...TASK, id: "native-c12" }, SOCKET, async () => ({ paneId: "pane-5" }));
			expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
			expect(mocks.baselines.get("native-c12")).toEqual({ pending: true, arrangement: "columns" });

			// The re-cut at the next event still uses columns.
			mocks.nativeTaskPaneLayout.mockResolvedValue({ ...zoomed, zoomedPaneId: null });
			await reapplyMainHalfLayout({ ...TASK, id: "native-c12" }, SOCKET);
			expect(baselineOf("native-c12")).toMatchObject({ arrangement: "columns" });

			// A click while still pending re-applies columns instead of falling back to rows.
			mocks.baselines.set("native-c12", { pending: true, arrangement: "columns" });
			mocks.nativeTaskPaneLayout.mockResolvedValue(zoomed);
			await cycleMainHalfLayout({ ...TASK, id: "native-c12" }, SOCKET);
			expect(baselineOf("native-c12")).toMatchObject({ arrangement: "columns" });
			expect(published()).toMatchObject({ zoomedPaneId: null });
		});

		it("reads the window once and never writes the manual marker before the click", async () => {
			const tree = splitPane(splitPane(createSplitTree(), "pane-1", "horizontal"), "pane-2", "vertical");
			reportMain(tree, GRID);
			mocks.nativeTaskPaneLayout.mockResolvedValue(tree);
			mocks.markerWrites.length = 0;
			await cycleMainHalfLayout({ ...TASK, id: "native-c13" }, SOCKET);
			expect(mocks.markerWrites).not.toContain(MAIN_HALF_MANUAL);
			expect(baselineOf("native-c13")).toMatchObject({ arrangement: "rows" });
		});

		it("the automatic re-cut does not ask to replace a manual marker", async () => {
			const tree = await cutWindow("native-c11", 3);
			await addTo(tree, splitPane(tree, "pane-3", "horizontal"), "native-c11");
			expect(mocks.setNativeTaskPaneLayout.mock.calls[0][2]?.replaceManual).toBeUndefined();
		});
	});
});
