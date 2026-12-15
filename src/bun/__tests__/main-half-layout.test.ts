/**
 * main-half-layout (IO part) — what makes the main agent keep the left half of its
 * window, and when the layout must stay out of the way.
 *
 * What must hold: one `select-layout` per event, and none when the geometry is already
 * right; the layout is remembered per window (tmux) or per task (native); a window the
 * user rearranged, a zoomed window, a window without a live main pane and every other
 * window are never touched; focus never moves; events of one task run one at a time.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Task } from "../../shared/types";
import { parseLayoutCells, planMainHalfLayout } from "../../shared/main-half-layout";
import { buildMainHalfTree } from "../../shared/split-tree-layouts";
import { closePane, createSplitTree, getPaneRects, listPaneIds, splitPane, type SplitTree } from "../../shared/split-tree";

const mocks = vi.hoisted(() => ({
	listPanes: vi.fn(),
	selectCustomLayout: vi.fn(),
	setWindowOption: vi.fn(),
	selectPane: vi.fn(),
	selectWindow: vi.fn(),
	getProject: vi.fn(),
	getTask: vi.fn(),
	backend: vi.fn(() => "tmux"),
	nativeTaskPaneLayout: vi.fn(),
	nativeTaskPanesState: vi.fn(),
	setNativeTaskPaneLayout: vi.fn(),
}));

vi.mock("../tmux", () => ({
	MAIN_HALF_LAYOUT_FORMAT: { formatString: "" },
	TMUX_MAIN_HALF_LAYOUT_OPTION: "@dev3_main_half_layout",
	taskSessionName: (taskId: string) => `dev3-task-${taskId}`,
	tmux: {
		listPanes: mocks.listPanes,
		selectCustomLayout: mocks.selectCustomLayout,
		setWindowOption: mocks.setWindowOption,
		selectPane: mocks.selectPane,
		selectWindow: mocks.selectWindow,
	},
}));
vi.mock("../data", () => ({ getProject: mocks.getProject, getTask: mocks.getTask }));
vi.mock("../task-terminal-backend", () => ({ taskTerminalBackendIdentity: mocks.backend }));
vi.mock("../native-task-panes", () => ({
	nativeTaskPaneLayout: mocks.nativeTaskPaneLayout,
	nativeTaskPanesState: mocks.nativeTaskPanesState,
	setNativeTaskPaneLayout: mocks.setNativeTaskPaneLayout,
}));
vi.mock("../logger", () => ({ createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }) }));

import { appendTargetFor, reapplyMainHalfLayout, withMainHalfLayout } from "../main-half-layout";

const TASK = { id: "aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee", seq: 7, projectId: "p1" } as unknown as Task;
const SOCKET = "dev3";
const W = 332;
const H = 93;
const ids = (count: number) => Array.from({ length: count }, (_, i) => `%${i}`);
const layoutOf = (count: number, width = W, height = H) => planMainHalfLayout({ width, height, paneIds: ids(count) }).layout;

interface WindowOptions {
	stored?: string;
	zoomed?: boolean;
	active?: boolean;
	windowId?: string;
	/** Pane ids in pane-index order; defaults to the layout's own order. */
	order?: string[];
}

/** What `list-panes -s` reports for one window described by its current layout. */
function windowRows(layout: string, options: WindowOptions = {}) {
	const order = options.order ?? [...parseLayoutCells(layout)!.panes.keys()];
	return order.map((paneId, paneIndex) => ({
		windowId: options.windowId ?? "@1",
		windowActive: options.active ?? true,
		paneIndex,
		paneId,
		zoomed: options.zoomed ?? false,
		stored: options.stored ?? "",
		layout,
	}));
}

/** The cells of the layout `select-layout` was last given. */
function appliedCells() {
	const calls = mocks.selectCustomLayout.mock.calls;
	return parseLayoutCells(calls[calls.length - 1][1] as string)!;
}

beforeEach(() => {
	vi.clearAllMocks();
	mocks.backend.mockReturnValue("tmux");
	mocks.getProject.mockResolvedValue({ id: "p1" });
	mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ main: true, paneId: "%0" }] } });
	mocks.selectCustomLayout.mockResolvedValue(undefined);
	mocks.setWindowOption.mockResolvedValue(undefined);
	mocks.setNativeTaskPaneLayout.mockResolvedValue(undefined);
	mocks.nativeTaskPanesState.mockResolvedValue(null);
});

describe("withMainHalfLayout on tmux", () => {
	it("1. main + the first viewer: tmux's own split is already the layout, so only the stored option is written", async () => {
		mocks.listPanes.mockResolvedValueOnce(windowRows(layoutOf(1))).mockResolvedValueOnce(windowRows(layoutOf(2)));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%1" }));

		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(2), { socket: SOCKET });
	});

	it("2. a viewer plus two reviewers: main 166, three rows of 31/30/30, in one select-layout", async () => {
		// The third pane was split off the viewer's half, so the window looks nothing like the target.
		const skewed = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x46,167,0,1,165x23,167,47,3,165x22,167,71,2]}";
		mocks.listPanes.mockResolvedValueOnce(windowRows(layoutOf(2), { stored: layoutOf(2) })).mockResolvedValueOnce(windowRows(skewed, { stored: layoutOf(2), order: ["%0", "%1", "%2", "%3"] }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%3" }));

		expect(mocks.selectCustomLayout).toHaveBeenCalledTimes(1);
		expect(mocks.selectCustomLayout).toHaveBeenCalledWith("@1", layoutOf(4), { socket: SOCKET });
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
		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
	});

	it("9. leaves a window the user rearranged alone, and tells the caller it is not managed", async () => {
		const dragged = "0000,332x93,0,0{150x93,0,0,0,181x93,151,0,1}";
		mocks.listPanes.mockResolvedValue(windowRows(dragged, { stored: layoutOf(2) }));
		let managed: boolean | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			managed = window.managed;
			return { paneId: "%2" };
		});

		expect(managed).toBe(false);
		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
	});

	it("11. leaves a zoomed window untouched", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { zoomed: true }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%3" }));
		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
	});

	it("13. does nothing when the main pane is gone, and says so", async () => {
		mocks.getTask.mockResolvedValue({ ...TASK, sessionState: { panes: [{ main: true, paneId: "%9" }] } });
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3)));
		let alive: boolean | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			alive = window.mainAlive;
			return { paneId: "%3" };
		});
		expect(alive).toBe(false);
		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
	});

	it("treats a main pane that is not the lowest pane index as unmanaged", async () => {
		mocks.listPanes.mockResolvedValue(windowRows(layoutOf(3), { order: ["%1", "%0", "%2"] }));
		await withMainHalfLayout(TASK, SOCKET, async () => ({ paneId: "%3" }));
		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
	});

	it("12. never touches another window of the session", async () => {
		const other = windowRows(layoutOf(4), { windowId: "@2", active: false }).map((row, i) => ({ ...row, paneId: `%${20 + i}` }));
		mocks.listPanes.mockResolvedValue([...windowRows(layoutOf(2), { stored: layoutOf(2) }), ...other]);
		let seen: Parameters<Parameters<typeof withMainHalfLayout>[2]>[0] | undefined;
		await withMainHalfLayout(TASK, SOCKET, async (window) => {
			seen = window;
			return { paneId: "" };
		});
		expect(seen!.others.map((pane) => pane.paneId)).toEqual(["%1"]);
		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
	});

	it("15. never changes focus", async () => {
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
		mocks.selectCustomLayout.mockRejectedValue(new Error("size mismatch"));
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
	it("3. after a viewer closed: main 166, two reviewers 46 rows each, never a 249-wide right side", async () => {
		const stored = layoutOf(4);
		// %1 (the viewer) closed; its neighbour grew over its rows but the old split was kept.
		const after = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x62,167,0,2,165x30,167,63,3]}";
		mocks.listPanes.mockResolvedValue(windowRows(after, { stored }));
		await reapplyMainHalfLayout(TASK, SOCKET);

		expect(mocks.selectCustomLayout).toHaveBeenCalledTimes(1);
		const cells = appliedCells();
		expect(cells.panes.get("%0")).toMatchObject({ width: 166, height: 93 });
		expect(["%2", "%3"].map((id) => cells.panes.get(id)!)).toMatchObject([{ width: 165, height: 46 }, { width: 165, height: 46 }]);
	});

	it("9. a main pane dragged wider while every pane stands is manual", async () => {
		const dragged = "0000,332x93,0,0{249x93,0,0,0,82x93,250,0[82x46,250,0,1,82x46,250,47,2]}";
		mocks.listPanes.mockResolvedValue(windowRows(dragged, { stored: layoutOf(3) }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
	});

	it("8. only main left: the window is full width already, the stored option is refreshed", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,332x93,0,0,0", { stored: layoutOf(3) }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(1), { socket: SOCKET });
	});

	it("8. auto layout resumes once only main is left, even after a manual change", async () => {
		mocks.listPanes.mockResolvedValue(windowRows("0000,332x93,0,0,0", { stored: "0000,332x93,0,0{100x93,0,0,0,231x93,101,0,1}" }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.setWindowOption).toHaveBeenCalledWith("@1", "@dev3_main_half_layout", layoutOf(1), { socket: SOCKET });
	});

	it("9. a removal in a window the user rearranged moves nothing", async () => {
		const preset = "0000,332x93,0,0[332x46,0,0,0,332x46,0,47,2]";
		mocks.listPanes.mockResolvedValue(windowRows(preset, { stored: layoutOf(3) }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
		expect(mocks.setWindowOption).not.toHaveBeenCalled();
	});

	it("10. a window resized proportionally is still managed", async () => {
		const stored = layoutOf(4);
		const resized = layoutOf(4, 300, 80);
		mocks.listPanes.mockResolvedValue(windowRows(resized, { stored }));
		await reapplyMainHalfLayout(TASK, SOCKET);
		// Already the right shape at the new size: only the stored option moves on.
		expect(mocks.selectCustomLayout).not.toHaveBeenCalled();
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

describe("appendTargetFor", () => {
	const window = { mainAlive: true, managed: true, appendTarget: "%5", mainWindowActive: true, others: [], nativeGrid: null };

	it("keeps a pane the caller named", () => {
		expect(appendTargetFor(window, "%2")).toBe("%2");
	});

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
		return buildMainHalfTree(tree, "pane-1", GRID);
	}

	beforeEach(() => {
		mocks.backend.mockReturnValue("native");
		mocks.nativeTaskPanesState.mockResolvedValue({ panes: [{ paneId: "pane-1", cols: 110, rows: 50 }] });
	});

	/** Run one add event against a tree, returning the tree that was published. */
	async function addTo(before: SplitTree, after: SplitTree, taskId = TASK.id): Promise<SplitTree | undefined> {
		mocks.nativeTaskPaneLayout.mockResolvedValueOnce(before).mockResolvedValue(after);
		mocks.setNativeTaskPaneLayout.mockClear();
		await withMainHalfLayout({ ...TASK, id: taskId }, SOCKET, async () => ({ paneId: "pane-9" }));
		return mocks.setNativeTaskPaneLayout.mock.calls[0]?.[1];
	}

	it("puts main on the left half and the rest as even rows after a split", async () => {
		const before = splitPane(createSplitTree(), "pane-1", "horizontal");
		const after = splitPane(before, "pane-2", "horizontal");
		const published = (await addTo(before, after, "native-1"))!;

		const rects = getPaneRects(published);
		expect(rects.get("pane-1")).toMatchObject({ x: 0, width: 0.5, height: 1 });
		expect(rects.get("pane-2")!.height).toBeCloseTo(0.5, 9);
		expect(rects.get("pane-3")!.height).toBeCloseTo(0.5, 9);
	});

	it("scales the window from the main pane before the split, not after", async () => {
		const before = splitPane(createSplitTree(), "pane-1", "horizontal");
		const after = [...Array(13).keys()].slice(2).reduce((tree, i) => splitPane(tree, `pane-${i}`, "vertical"), before);
		mocks.nativeTaskPanesState.mockResolvedValue({ panes: [{ paneId: "pane-1", cols: 110, rows: 50 }] });
		const published = (await addTo(before, after, "native-2"))!;
		// 12 right panes on 50 rows would be 4 tall: two columns.
		const columns = new Set(listPaneIds(published).filter((id) => id !== "pane-1").map((id) => getPaneRects(published).get(id)!.x));
		expect(columns.size).toBe(2);
	});

	it("leaves a tree the user rearranged alone", async () => {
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

	it("does nothing on a zoomed tree or when the main pane is gone", async () => {
		const zoomed = { ...applied(3), zoomedPaneId: "pane-2" };
		mocks.nativeTaskPaneLayout.mockResolvedValue(zoomed);
		await reapplyMainHalfLayout({ ...TASK, id: "native-5" }, SOCKET);
		mocks.nativeTaskPaneLayout.mockResolvedValue(closePane(applied(3), "pane-1"));
		await reapplyMainHalfLayout({ ...TASK, id: "native-5" }, SOCKET);
		expect(mocks.setNativeTaskPaneLayout).not.toHaveBeenCalled();
	});

	it("never touches tmux", async () => {
		mocks.nativeTaskPaneLayout.mockResolvedValue(applied(3));
		await reapplyMainHalfLayout({ ...TASK, id: "native-6" }, SOCKET);
		expect(mocks.listPanes).not.toHaveBeenCalled();
	});
});
