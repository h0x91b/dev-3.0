/**
 * main-half-layout (pure part) — main keeps the left half at full height; every
 * other pane shares the right half as equal rows, cut into columns only when rows
 * would drop below the minimum. Also: the tmux layout string and checksum, the
 * "did the user rearrange this?" check and the native tree.
 */
import { describe, it, expect } from "vitest";
import {
	MAIN_HALF_ARRANGEMENTS,
	MAIN_HALF_MANUAL,
	MAIN_HALF_PENDING,
	chooseCycleArrangement,
	evenShares,
	layoutChecksum,
	mainHalfLayoutManaged,
	nativeMainHalfManaged,
	parseLayoutCells,
	parseMainHalfArrangement,
	planMainHalfGrid,
	planMainHalfLayout,
	type MainHalfArrangement,
} from "../../shared/main-half-layout";
import { buildMainHalfTree } from "../../shared/split-tree-layouts";
import { PANE_SPLIT_MIN_COLS, PANE_SPLIT_MIN_ROWS } from "../../shared/pane-split-plan";
import { closePane, createSplitTree, getPaneRects, listPaneIds, splitPane, type SplitTree } from "../../shared/split-tree";

const required = <T>(value: T | null): T => {
	if (value === null) throw new Error("the plan did not fit");
	return value;
};
const mustPlan = (input: Parameters<typeof planMainHalfLayout>[0]) => required(planMainHalfLayout(input));
const mustGrid = (input: Parameters<typeof planMainHalfGrid>[0]) => required(planMainHalfGrid(input));
const mustTree = (...args: Parameters<typeof buildMainHalfTree>) => required(buildMainHalfTree(...args));

const ids = (count: number) => Array.from({ length: count }, (_, i) => `%${i}`);
const sizeOf = (layout: NonNullable<ReturnType<typeof planMainHalfLayout>>, id: string) => {
	const { width, height } = layout.rects.get(id)!;
	return `${width}x${height}`;
};

describe("evenShares and the checksum", () => {
	it("gives the remainder to the first shares", () => {
		expect(evenShares(91, 3)).toEqual([31, 30, 30]);
		expect(evenShares(92, 2)).toEqual([46, 46]);
	});

	it("matches the checksum tmux itself printed for a two-pane window", () => {
		expect(layoutChecksum("332x93,0,0{166x93,0,0,0,165x93,167,0,1}")).toBe("af2e");
	});

	it("pads to four hex digits", () => {
		expect(layoutChecksum("")).toBe("0000");
	});
});

describe("planMainHalfLayout on a 332x93 window", () => {
	it("main + 1 viewer: main 166, viewer 165x93 (exactly what tmux's own split gives)", () => {
		const plan = mustPlan({ width: 332, height: 93, paneIds: ids(2) });
		expect(plan.layout).toBe("af2e,332x93,0,0{166x93,0,0,0,165x93,167,0,1}");
	});

	it("main + 3 on the right: main 166, three rows 31/30/30, all 165 wide", () => {
		const plan = mustPlan({ width: 332, height: 93, paneIds: ids(4) });
		expect(sizeOf(plan, "%0")).toBe("166x93");
		expect(["%1", "%2", "%3"].map((id) => sizeOf(plan, id))).toEqual(["165x31", "165x30", "165x30"]);
		expect(plan.rects.get("%2")).toMatchObject({ left: 167, top: 32 });
	});

	it("main + 2 on the right: two rows of 46, never a 249-wide right side", () => {
		const plan = mustPlan({ width: 332, height: 93, paneIds: ids(3) });
		expect(sizeOf(plan, "%0")).toBe("166x93");
		expect(["%1", "%2"].map((id) => sizeOf(plan, id))).toEqual(["165x46", "165x46"]);
	});

	it("keeps the pane order: the others fill the right half top to bottom in the order given", () => {
		const plan = mustPlan({ width: 332, height: 93, paneIds: ["%7", "%2", "%9", "%4"] });
		const tops = ["%2", "%9", "%4"].map((id) => plan.rects.get(id)!.top);
		expect(tops).toEqual([...tops].sort((a, b) => a - b));
	});

	it("twelve right panes cut into two columns of six, each at least 40 wide and 8 tall", () => {
		const plan = mustPlan({ width: 332, height: 93, paneIds: ids(13) });
		const right = [...plan.rects].filter(([id]) => id !== "%0").map(([, rect]) => rect);
		expect(new Set(right.map((rect) => rect.left)).size).toBe(2);
		for (const rect of right) {
			expect(rect.width).toBeGreaterThanOrEqual(PANE_SPLIT_MIN_COLS);
			expect(rect.height).toBeGreaterThanOrEqual(PANE_SPLIT_MIN_ROWS);
		}
		expect(plan.rects.get("%1")).toMatchObject({ left: 167, top: 0, width: 82 });
		expect(plan.rects.get("%7")).toMatchObject({ left: 250, top: 0, width: 82 });
		// Columns fill top to bottom, then left to right.
		expect(plan.rects.get("%6")!.left).toBe(167);
		expect(plan.rects.get("%7")!.left).toBe(250);
	});

	it("uses the fewest columns that make rows tall enough", () => {
		// 7 rows of 12 in one column need 93 - 6 over 7 = 12.4: one column is enough.
		expect(mustGrid({ cols: 332, rows: 93, others: 7, separator: 1 }).columns).toHaveLength(1);
		// 12 rows would be 6 tall: two columns.
		expect(mustGrid({ cols: 332, rows: 93, others: 12, separator: 1 }).columns).toHaveLength(2);
	});

	it("tiles the whole window: pane cells plus divider cells are exactly the window, none overlapping", () => {
		for (const count of [1, 2, 5, 12, 20]) {
			const plan = mustPlan({ width: 332, height: 93, paneIds: ids(count + 1) });
			const grid = mustGrid({ cols: 332, rows: 93, others: count, separator: 1 });
			const cells = new Set<string>();
			for (const rect of plan.rects.values()) {
				for (let x = rect.left; x < rect.left + rect.width; x++) {
					for (let y = rect.top; y < rect.top + rect.height; y++) cells.add(`${x},${y}`);
				}
			}
			const paneCells = [...plan.rects.values()].reduce((sum, rect) => sum + rect.width * rect.height, 0);
			const verticalDividers = grid.columns.length * 93;
			const horizontalDividers = grid.columns.reduce((sum, column) => sum + (column.rows.length - 1) * column.width, 0);
			expect(cells.size).toBe(paneCells);
			expect(paneCells + verticalDividers + horizontalDividers).toBe(332 * 93);
		}
	});

	it("a narrow window (right half under 80) gets one column even when rows get short", () => {
		const grid = mustGrid({ cols: 120, rows: 40, others: 10, separator: 1 });
		expect(grid.columns).toHaveLength(1);
		expect(Math.min(...grid.columns[0].rows)).toBeLessThan(PANE_SPLIT_MIN_ROWS);
	});

	it("uses the most columns that fit when even they cannot reach the minimum height", () => {
		// Right half 110 wide fits two 40-wide columns; 30 panes on 40 rows stay short anyway.
		const grid = mustGrid({ cols: 221, rows: 40, others: 30, separator: 1 });
		expect(grid.columns).toHaveLength(2);
		expect(grid.columns.map((column) => column.rows.length)).toEqual([15, 15]);
	});

	it("does not fit when a row would get no cell at all", () => {
		expect(planMainHalfGrid({ cols: 221, rows: 24, others: 30, separator: 1 })).toBeNull();
		expect(planMainHalfLayout({ width: 120, height: 20, paneIds: ids(12) })).toBeNull();
		expect(planMainHalfGrid({ cols: 120, rows: 20, others: 11, separator: 0 })).not.toBeNull();
		expect(planMainHalfGrid({ cols: 120, rows: 10, others: 11, separator: 0 })).toBeNull();
	});

	it("main alone fills the whole window", () => {
		const plan = mustPlan({ width: 332, height: 93, paneIds: ["%5"] });
		expect(plan.layout).toBe(`${layoutChecksum("332x93,0,0,5")},332x93,0,0,5`);
		expect(plan.rects.get("%5")).toEqual({ left: 0, top: 0, width: 332, height: 93 });
	});

	it("round-trips through the parser, ids and cells intact", () => {
		const plan = mustPlan({ width: 332, height: 93, paneIds: ids(13) });
		const parsed = parseLayoutCells(plan.layout)!;
		expect(parsed.width).toBe(332);
		expect(parsed.height).toBe(93);
		expect(parsed.panes).toEqual(plan.rects);
	});

	it("keys leaf cells by pane id, ignores containers and reads the id, not the index", () => {
		const geom = parseLayoutCells("21be,200x50,0,0{100x50,0,0,0,99x50,101,0[99x25,101,0,1,99x24,101,26,2]}")!.panes;
		expect(geom.get("%0")).toEqual({ left: 0, top: 0, width: 100, height: 50 });
		expect(geom.get("%1")).toEqual({ left: 101, top: 0, width: 99, height: 25 });
		expect(geom.get("%2")).toEqual({ left: 101, top: 26, width: 99, height: 24 });
		expect(geom.size).toBe(3);
		const killed = parseLayoutCells("4f3b,200x50,0,0{100x50,0,0,0,99x50,101,0,2}")!.panes;
		expect([...killed.keys()]).toEqual(["%0", "%2"]);
	});

	it("rejects text that is not a layout", () => {
		expect(parseLayoutCells("")).toBeNull();
		expect(parseLayoutCells("not a layout")).toBeNull();
	});
});

describe("mainHalfLayoutManaged", () => {
	const window = (count: number, width = 332, height = 93) => mustPlan({ width, height, paneIds: ids(count) }).layout;

	it("is manual when dev3 never cut the window, managed when one pane is left", () => {
		expect(mainHalfLayoutManaged({ stored: "", current: window(4) })).toBe(false);
		expect(mainHalfLayoutManaged({ stored: "", current: window(1) })).toBe(true);
		expect(mainHalfLayoutManaged({ stored: window(4), current: window(1) })).toBe(true);
	});

	it("stays manual whatever the geometry says, until one pane is left", () => {
		expect(mainHalfLayoutManaged({ stored: MAIN_HALF_MANUAL, current: window(4) })).toBe(false);
		expect(mainHalfLayoutManaged({ stored: MAIN_HALF_MANUAL, current: window(1) })).toBe(true);
	});

	it("is managed while a re-cut is pending, whatever the geometry says", () => {
		const preset = "0000,332x93,0,0[332x31,0,0,0,332x30,0,32,1,332x30,0,63,2]";
		expect(mainHalfLayoutManaged({ stored: MAIN_HALF_PENDING, current: preset })).toBe(true);
	});

	it("stays managed when the window is exactly as it was applied", () => {
		expect(mainHalfLayoutManaged({ stored: window(4), current: window(4) })).toBe(true);
	});

	it("is manual when a pane the stored layout does not know shows up", () => {
		const current = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0,1,165x20,167,0,9}";
		expect(mainHalfLayoutManaged({ stored: window(2), current })).toBe(false);
	});

	it("stays managed after a pane left and its neighbours grew into its room", () => {
		// %2 closed: %1 and %3 took the rows of the old three-row stack.
		const current = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x46,167,0,1,165x46,167,47,3]}";
		expect(mainHalfLayoutManaged({ stored: window(4), current })).toBe(true);
	});

	it("stays managed after the last right pane left and main took the whole window", () => {
		expect(mainHalfLayoutManaged({ stored: window(2), current: "0000,332x93,0,0,0" })).toBe(true);
	});

	it("stays managed when the window is resized, whatever the new cells are", () => {
		// 80x24 to 332x93: cells scaled from the old ones would be off by more than any fixed tolerance.
		expect(mainHalfLayoutManaged({ stored: window(4, 80, 24), current: window(4) })).toBe(true);
		expect(mainHalfLayoutManaged({ stored: window(4), current: window(4, 80, 24) })).toBe(true);
	});

	it("stays managed when a width change gives the whole delta to the first right column", () => {
		// 220x50 with main + 6 has two right columns; at 240x50 tmux resizes only the first one: 64 and 54.
		const resized = `0000,240x50,0,0{120x50,0,0,0,119x50,121,0{64x50,121,0[64x16,121,0,1,64x16,121,17,2,64x16,121,34,3],54x50,186,0[54x16,186,0,4,54x16,186,17,5,54x16,186,34,6]}}`;
		expect(mainHalfLayoutManaged({ stored: window(7, 220, 50), current: resized })).toBe(true);
	});

	it("is manual when only the height changed and a column width was dragged", () => {
		// 160x40 to 160x41: the widths did not resize, so main going 80 to 110 columns is the user's drag.
		const dragged = "0000,160x41,0,0{110x41,0,0,0,49x41,111,0[49x20,111,0,1,49x20,111,21,2]}";
		expect(mainHalfLayoutManaged({ stored: window(3, 160, 40), current: dragged })).toBe(false);
		const untouched = mustPlan({ width: 160, height: 41, paneIds: ids(3) }).layout;
		expect(mainHalfLayoutManaged({ stored: window(3, 160, 40), current: untouched })).toBe(true);
	});

	it("is manual when only the width changed and a row height was dragged", () => {
		const dragged = "0000,180x40,0,0{89x40,0,0,0,90x40,90,0[90x30,90,0,1,90x9,90,31,2]}";
		expect(mainHalfLayoutManaged({ stored: window(3, 160, 40), current: dragged })).toBe(false);
	});

	it("is manual after a resize when the topology changed too", () => {
		const preset = "0000,240x50,0,0[240x16,0,0,0,240x16,0,17,1,240x16,0,34,2]";
		expect(mainHalfLayoutManaged({ stored: window(3, 220, 50), current: preset })).toBe(false);
		const handSplit = "0000,240x50,0,0{119x50,0,0,0,120x50,120,0[120x25,120,0,1,120x24,120,26,9]}";
		expect(mainHalfLayoutManaged({ stored: window(2, 220, 50), current: handSplit })).toBe(false);
	});

	it("compares topology with closed panes collapsed after a resize", () => {
		// The second right column is gone and the first one is left, at a new width.
		const current = "0000,240x50,0,0{119x50,0,0,0,120x50,120,0[120x16,120,0,1,120x16,120,17,2,120x16,120,34,3]}";
		expect(mainHalfLayoutManaged({ stored: window(7, 220, 50), current })).toBe(true);
	});

	it("is manual after the user dragged a divider", () => {
		const dragged = "0000,332x93,0,0{150x93,0,0,0,181x93,151,0[181x31,151,0,1,181x30,151,32,2,181x30,151,63,3]}";
		expect(mainHalfLayoutManaged({ stored: window(4), current: dragged })).toBe(false);
	});

	it("is manual after the user picked a preset", () => {
		const preset = "0000,332x93,0,0[332x31,0,0,0,332x30,0,32,1,332x30,0,63,2]";
		expect(mainHalfLayoutManaged({ stored: window(3), current: preset })).toBe(false);
	});

	it("is manual after the user split a pane by hand", () => {
		const split = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x46,167,0,1,165x46,167,47,9]}";
		expect(mainHalfLayoutManaged({ stored: window(2), current: split })).toBe(false);
	});

	it("is manual when a pane grew while no pane left", () => {
		const grown = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x60,167,0,1,165x32,167,61,2]}";
		expect(mainHalfLayoutManaged({ stored: window(3), current: grown })).toBe(false);
	});

	it("is not managed when the current layout cannot be read", () => {
		expect(mainHalfLayoutManaged({ stored: window(3), current: "" })).toBe(false);
	});
});

describe("buildMainHalfTree", () => {
	function treeWith(count: number): SplitTree {
		let tree = createSplitTree();
		for (let i = 1; i < count; i++) tree = splitPane(tree, listPaneIds(tree)[i - 1], i % 2 ? "horizontal" : "vertical");
		return tree;
	}

	it("puts main on the left half and the rest in one even column", () => {
		const tree = mustTree(treeWith(4), "pane-1", { cols: 220, rows: 50 });
		const rects = getPaneRects(tree);
		expect(rects.get("pane-1")).toMatchObject({ x: 0, y: 0, width: 0.5, height: 1 });
		const right = listPaneIds(tree).filter((id) => id !== "pane-1").map((id) => rects.get(id)!);
		for (const rect of right) {
			expect(rect.x).toBe(0.5);
			expect(rect.width).toBe(0.5);
			expect(rect.height).toBeCloseTo(1 / 3, 9);
		}
	});

	it("cuts the right half into columns when rows would be short", () => {
		const tree = mustTree(treeWith(13), "pane-1", { cols: 220, rows: 50 });
		const rects = getPaneRects(tree);
		const right = listPaneIds(tree).filter((id) => id !== "pane-1").map((id) => rects.get(id)!);
		expect(new Set(right.map((rect) => rect.x)).size).toBe(2);
		for (const rect of right) expect(rect.height * 50).toBeGreaterThanOrEqual(PANE_SPLIT_MIN_ROWS);
	});

	it("keeps the active and zoomed pane and advances the split ordinal", () => {
		const base = treeWith(3);
		const tree = mustTree({ ...base, activePaneId: "pane-2" }, "pane-1", { cols: 220, rows: 50 });
		expect(tree.activePaneId).toBe("pane-2");
		expect(tree.nextSplitOrdinal).toBeGreaterThan(base.nextSplitOrdinal);
		expect(new Set(listPaneIds(tree))).toEqual(new Set(listPaneIds(base)));
	});

	it("gives up when a row would get no cell", () => {
		expect(buildMainHalfTree(treeWith(13), "pane-1", { cols: 120, rows: 10 })).toBeNull();
	});

	it("leaves a lone main pane alone", () => {
		const base = createSplitTree();
		expect(mustTree(base, "pane-1", { cols: 220, rows: 50 })).toBe(base);
	});
});

describe("nativeMainHalfManaged", () => {
	const applied = (count: number) => {
		let tree = createSplitTree();
		for (let i = 1; i < count; i++) tree = splitPane(tree, listPaneIds(tree)[i - 1], "horizontal");
		return mustTree(tree, "pane-1", { cols: 220, rows: 50 });
	};

	it("is manual without a stored tree once there are several panes, managed with one pane", () => {
		expect(nativeMainHalfManaged({ stored: undefined, current: applied(3) })).toBe(false);
		expect(nativeMainHalfManaged({ stored: undefined, current: createSplitTree() })).toBe(true);
		expect(nativeMainHalfManaged({ stored: applied(3), current: createSplitTree() })).toBe(true);
	});

	it("honours the manual and pending markers", () => {
		expect(nativeMainHalfManaged({ stored: MAIN_HALF_MANUAL, current: applied(3) })).toBe(false);
		expect(nativeMainHalfManaged({ stored: MAIN_HALF_MANUAL, current: createSplitTree() })).toBe(true);
		expect(nativeMainHalfManaged({ stored: MAIN_HALF_PENDING, current: applied(3) })).toBe(true);
	});

	it("is managed when the tree is exactly the stored one", () => {
		expect(nativeMainHalfManaged({ stored: applied(4), current: applied(4) })).toBe(true);
	});

	it("is managed after a pane closed and its parent split collapsed", () => {
		const stored = applied(4);
		expect(nativeMainHalfManaged({ stored, current: closePane(stored, "pane-3") })).toBe(true);
		expect(nativeMainHalfManaged({ stored, current: closePane(stored, "pane-2") })).toBe(true);
	});

	it("is manual for a pane the stored tree does not know", () => {
		const stored = applied(3);
		expect(nativeMainHalfManaged({ stored, current: splitPane(stored, "pane-3", "vertical") })).toBe(false);
	});

	it("is manual after the user dragged a divider", () => {
		const stored = applied(3);
		const root = stored.root.type === "split" ? { ...stored.root, ratio: 0.3 } : stored.root;
		expect(nativeMainHalfManaged({ stored, current: { ...stored, root } })).toBe(false);
	});

	it("is manual after the user split a pane by hand", () => {
		const stored = applied(3);
		expect(nativeMainHalfManaged({ stored, current: splitPane(stored, "pane-2", "horizontal") })).toBe(false);
	});
});

describe("arrangements of the right half", () => {
	const tmuxGrid = (others: number, arrangement?: MainHalfArrangement) => mustGrid({ cols: 332, rows: 93, others, separator: 1, arrangement });
	const shape = (others: number, arrangement?: MainHalfArrangement) => tmuxGrid(others, arrangement).columns.map((column) => column.rows.length);

	it("rows keeps the fewest columns, columns the widest cut, grid about as many columns as rows", () => {
		expect(shape(5, "rows")).toEqual([5]);
		expect(shape(5, "columns")).toEqual([2, 1, 1, 1]);
		expect(shape(5, "grid")).toEqual([2, 2, 1]);
		expect(shape(3, "columns")).toEqual([1, 1, 1]);
		expect(shape(3, "grid")).toEqual([2, 1]);
		expect(shape(5)).toEqual(shape(5, "rows"));
	});

	it("caps every arrangement by the columns that fit and gives one pane the whole half", () => {
		expect(shape(9, "columns")).toHaveLength(4);
		expect(shape(16, "grid")).toHaveLength(4);
		expect(shape(1, "columns")).toEqual([1]);
		expect(shape(1, "grid")).toEqual([1]);
		expect(mustGrid({ cols: 220, rows: 50, others: 6, separator: 0, arrangement: "columns" }).columns).toHaveLength(2);
	});

	it("builds the tmux layout and the native tree per arrangement", () => {
		const columns = mustPlan({ width: 332, height: 93, paneIds: ids(4), arrangement: "columns" });
		expect(["%1", "%2", "%3"].map((id) => sizeOf(columns, id))).toEqual(["55x93", "54x93", "54x93"]);
		expect(mustPlan({ width: 332, height: 93, paneIds: ids(4) }).layout).toBe(mustPlan({ width: 332, height: 93, paneIds: ids(4), arrangement: "rows" }).layout);

		let tree = createSplitTree();
		for (let i = 1; i < 4; i++) tree = splitPane(tree, listPaneIds(tree)[i - 1], "horizontal");
		const columnsTree = mustTree(tree, "pane-1", { cols: 220, rows: 50 }, "columns");
		const rects = getPaneRects(columnsTree);
		expect(new Set(["pane-2", "pane-3", "pane-4"].map((id) => rects.get(id)!.x)).size).toBe(2);
		expect(rects.get("pane-1")).toMatchObject({ x: 0, width: 0.5, height: 1 });
	});

	it("gives no plan when the panes would get less than one cell, in every arrangement", () => {
		for (const arrangement of MAIN_HALF_ARRANGEMENTS) {
			expect(planMainHalfLayout({ width: 100, height: 3, paneIds: ids(6), arrangement })).toBeNull();
			expect(planMainHalfGrid({ cols: 100, rows: 3, others: 5, separator: 1, arrangement })).toBeNull();
		}
	});

	it("reads a stored arrangement, with rows for nothing or anything unknown", () => {
		expect(["columns", "grid", "rows"].map(parseMainHalfArrangement)).toEqual(["columns", "grid", "rows"]);
		expect([undefined, null, "", "diagonal"].map(parseMainHalfArrangement)).toEqual(["rows", "rows", "rows", "rows"]);
	});
});

describe("chooseCycleArrangement", () => {
	const window = { cols: 332, rows: 93, separator: 1 } as const;
	const cutKey = (size: { cols: number; rows: number }, others: number, arrangement: MainHalfArrangement) => JSON.stringify(planMainHalfGrid({ ...size, others, separator: 1, arrangement })?.columns.map((column) => column.rows.length));
	/** The screen shows the remembered arrangement as cut for a window of `cut` size (the current size unless it drifted). */
	const choose = (others: number, remembered: MainHalfArrangement, extra: { cols?: number; rows?: number; shape?: boolean; pending?: boolean; zoomed?: boolean; cut?: { cols: number; rows: number } } = {}) => {
		const size = { cols: extra.cols ?? window.cols, rows: extra.rows ?? window.rows };
		const shownKey = cutKey(extra.cut ?? size, others, remembered);
		return chooseCycleArrangement({ ...size, separator: 1, others, window: extra.shape === false ? "outside" : extra.pending ? "pending" : "managed", remembered, zoomed: extra.zoomed ?? false, onScreen: (kind) => cutKey(size, others, kind) === shownKey });
	};
	const walk = (others: number) => {
		const seen: MainHalfArrangement[] = ["rows"];
		for (let step = 0; step < 4; step++) {
			const next = choose(others, seen[seen.length - 1]);
			if (next === "unchanged" || next === "tooSmall") return next;
			seen.push(next);
		}
		return seen;
	};

	it("walks rows -> columns -> grid -> rows when every cut differs (three and five other panes)", () => {
		expect(walk(3)).toEqual(["rows", "columns", "grid", "rows", "columns"]);
		expect(walk(5)).toEqual(["rows", "columns", "grid", "rows", "columns"]);
	});

	it("skips grid when it cuts the same cells as columns (two other panes), and stops with one", () => {
		expect(walk(2)).toEqual(["rows", "columns", "rows", "columns", "rows"]);
		expect(walk(1)).toBe("unchanged");
		expect(choose(0, "rows")).toBe("unchanged");
	});

	it("restores rows outside dev3's shape, whatever was remembered", () => {
		expect(choose(5, "grid", { shape: false })).toBe("rows");
		expect(choose(1, "columns", { shape: false })).toBe("rows");
	});

	it("applies the remembered arrangement while a pane is pending", () => {
		expect(choose(5, "columns", { pending: true })).toBe("columns");
	});

	it("puts the remembered cut on screen when the window drifted from it, rather than stepping to a candidate that already is the screen", () => {
		// Columns cut for 180x40 (two columns) and shown in 260x40, where columns would be three; grid is the two columns on screen.
		expect(choose(3, "columns", { cols: 260, rows: 40, cut: { cols: 180, rows: 40 } })).toBe("columns");
		expect(choose(3, "columns", { cols: 260, rows: 40 })).toBe("grid");
	});

	it("re-applies the remembered arrangement when every arrangement cuts alike but the screen drifted, and leaves a matching screen alone", () => {
		expect(choose(7, "rows", { cols: 220, rows: 50, cut: { cols: 100, rows: 50 } })).toBe("rows");
		expect(choose(7, "rows", { cols: 220, rows: 50 })).toBe("unchanged");
	});

	it("skips an arrangement that does not fit while the remembered one does, instead of dropping to the fallback", () => {
		// 7 right panes in a 3-row window: columns fits, grid does not, rows cuts like columns.
		expect(choose(7, "columns", { rows: 3 })).toBe("unchanged");
		expect(planMainHalfGrid({ ...window, rows: 3, others: 7, arrangement: "grid" })).toBeNull();
	});

	it("re-applies the remembered arrangement on a zoomed window when nothing else would change, and leaves the rest alone", () => {
		expect(choose(7, "rows", { cols: 220, rows: 50, zoomed: true })).toBe("rows");
		expect(choose(1, "columns", { zoomed: true })).toBe("columns");
		expect(choose(0, "rows", { zoomed: true })).toBe("rows");
		expect(choose(5, "rows", { zoomed: true })).toBe("columns");
		expect(choose(5, "rows", { shape: false, zoomed: true })).toBe("rows");
	});

	it("reports a window too small for the cut it already has, instead of reporting nothing to change", () => {
		expect(choose(5, "rows", { cols: 100, rows: 3 })).toBe("tooSmall");
		expect(choose(8, "columns", { cols: 128, rows: 12 })).toBe("tooSmall");
	});

	it("reports a window too small for the cut", () => {
		expect(choose(5, "rows", { cols: 100, rows: 3, shape: false })).toBe("tooSmall");
	});
});
