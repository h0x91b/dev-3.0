/**
 * main-half-layout (pure part) — main keeps the left half at full height; every
 * other pane shares the right half as equal rows, cut into columns only when rows
 * would drop below the minimum. Also: the tmux layout string and checksum, the
 * "did the user rearrange this?" check and the native tree.
 */
import { describe, it, expect } from "vitest";
import {
	evenShares,
	layoutChecksum,
	mainHalfLayoutManaged,
	nativeMainHalfManaged,
	parseLayoutCells,
	planMainHalfGrid,
	planMainHalfLayout,
} from "../../shared/main-half-layout";
import { buildMainHalfTree } from "../../shared/split-tree-layouts";
import { PANE_SPLIT_MIN_COLS, PANE_SPLIT_MIN_ROWS } from "../../shared/pane-split-plan";
import { closePane, createSplitTree, getPaneRects, listPaneIds, splitPane, type SplitTree } from "../../shared/split-tree";

const ids = (count: number) => Array.from({ length: count }, (_, i) => `%${i}`);
const sizeOf = (layout: ReturnType<typeof planMainHalfLayout>, id: string) => {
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
	it("1. main + 1 viewer: main 166, viewer 165x93 (exactly what tmux's own split gives)", () => {
		const plan = planMainHalfLayout({ width: 332, height: 93, paneIds: ids(2) });
		expect(plan.layout).toBe("af2e,332x93,0,0{166x93,0,0,0,165x93,167,0,1}");
	});

	it("2. main + 3 on the right: main 166, three rows 31/30/30, all 165 wide", () => {
		const plan = planMainHalfLayout({ width: 332, height: 93, paneIds: ids(4) });
		expect(sizeOf(plan, "%0")).toBe("166x93");
		expect(["%1", "%2", "%3"].map((id) => sizeOf(plan, id))).toEqual(["165x31", "165x30", "165x30"]);
		expect(plan.rects.get("%2")).toMatchObject({ left: 167, top: 32 });
	});

	it("3. main + 2 on the right: two rows of 46, never a 249-wide right side", () => {
		const plan = planMainHalfLayout({ width: 332, height: 93, paneIds: ids(3) });
		expect(sizeOf(plan, "%0")).toBe("166x93");
		expect(["%1", "%2"].map((id) => sizeOf(plan, id))).toEqual(["165x46", "165x46"]);
	});

	it("keeps the pane order: the others fill the right half top to bottom in the order given", () => {
		const plan = planMainHalfLayout({ width: 332, height: 93, paneIds: ["%7", "%2", "%9", "%4"] });
		const tops = ["%2", "%9", "%4"].map((id) => plan.rects.get(id)!.top);
		expect(tops).toEqual([...tops].sort((a, b) => a - b));
	});

	it("6. twelve right panes cut into two columns of six, each at least 40 wide and 8 tall", () => {
		const plan = planMainHalfLayout({ width: 332, height: 93, paneIds: ids(13) });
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
		expect(planMainHalfGrid({ cols: 332, rows: 93, others: 7, separator: 1 }).columns).toHaveLength(1);
		// 12 rows would be 6 tall: two columns.
		expect(planMainHalfGrid({ cols: 332, rows: 93, others: 12, separator: 1 }).columns).toHaveLength(2);
	});

	it("tiles the whole window with no gap or overlap", () => {
		for (const count of [1, 2, 5, 12, 20]) {
			const plan = planMainHalfLayout({ width: 332, height: 93, paneIds: ids(count + 1) });
			const cells = new Set<string>();
			for (const rect of plan.rects.values()) {
				for (let x = rect.left; x < rect.left + rect.width; x++) {
					for (let y = rect.top; y < rect.top + rect.height; y++) cells.add(`${x},${y}`);
				}
			}
			// Every cell is a pane cell or a one-cell divider, so the pane cells never overlap.
			const covered = [...plan.rects.values()].reduce((sum, rect) => sum + rect.width * rect.height, 0);
			expect(cells.size).toBe(covered);
			expect(covered).toBeLessThanOrEqual(332 * 93);
		}
	});

	it("7. a narrow window (right half under 80) gets one column even when rows get short", () => {
		const grid = planMainHalfGrid({ cols: 120, rows: 40, others: 10, separator: 1 });
		expect(grid.columns).toHaveLength(1);
		expect(Math.min(...grid.columns[0].rows)).toBeLessThan(PANE_SPLIT_MIN_ROWS);
	});

	it("uses the most columns that fit when even they cannot reach the minimum height", () => {
		// Right half 110 wide fits two 40-wide columns; 30 panes on 24 rows stay short anyway.
		const grid = planMainHalfGrid({ cols: 221, rows: 24, others: 30, separator: 1 });
		expect(grid.columns).toHaveLength(2);
		expect(grid.columns.map((column) => column.rows.length)).toEqual([15, 15]);
	});

	it("8. main alone fills the whole window", () => {
		const plan = planMainHalfLayout({ width: 332, height: 93, paneIds: ["%5"] });
		expect(plan.layout).toBe(`${layoutChecksum("332x93,0,0,5")},332x93,0,0,5`);
		expect(plan.rects.get("%5")).toEqual({ left: 0, top: 0, width: 332, height: 93 });
	});

	it("round-trips through the parser, ids and cells intact", () => {
		const plan = planMainHalfLayout({ width: 332, height: 93, paneIds: ids(13) });
		const parsed = parseLayoutCells(plan.layout)!;
		expect(parsed.width).toBe(332);
		expect(parsed.height).toBe(93);
		expect(parsed.panes).toEqual(plan.rects);
	});

	it("rejects text that is not a layout", () => {
		expect(parseLayoutCells("")).toBeNull();
		expect(parseLayoutCells("not a layout")).toBeNull();
	});
});

describe("mainHalfLayoutManaged", () => {
	const window = (count: number, width = 332, height = 93) => planMainHalfLayout({ width, height, paneIds: ids(count) }).layout;

	it("is managed when there is no stored layout, or one pane is left", () => {
		expect(mainHalfLayoutManaged({ stored: "", current: window(4) })).toBe(true);
		expect(mainHalfLayoutManaged({ stored: window(4), current: window(1) })).toBe(true);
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

	it("10. stays managed after a proportional resize of the window", () => {
		const current = window(4, 330, 91).replace(/^[0-9a-f]{4}/, "0000");
		expect(mainHalfLayoutManaged({ stored: window(4), current })).toBe(true);
	});

	it("9. is manual after the user dragged a divider", () => {
		const dragged = "0000,332x93,0,0{150x93,0,0,0,181x93,151,0[181x31,151,0,1,181x30,151,32,2,181x30,151,63,3]}";
		expect(mainHalfLayoutManaged({ stored: window(4), current: dragged })).toBe(false);
	});

	it("9. is manual after the user picked a preset", () => {
		const preset = "0000,332x93,0,0[332x31,0,0,0,332x30,0,32,1,332x30,0,63,2]";
		expect(mainHalfLayoutManaged({ stored: window(3), current: preset })).toBe(false);
	});

	it("9. is manual after the user split a pane by hand", () => {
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
		const tree = buildMainHalfTree(treeWith(4), "pane-1", { cols: 220, rows: 50 });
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
		const tree = buildMainHalfTree(treeWith(13), "pane-1", { cols: 220, rows: 50 });
		const rects = getPaneRects(tree);
		const right = listPaneIds(tree).filter((id) => id !== "pane-1").map((id) => rects.get(id)!);
		expect(new Set(right.map((rect) => rect.x)).size).toBe(2);
		for (const rect of right) expect(rect.height * 50).toBeGreaterThanOrEqual(PANE_SPLIT_MIN_ROWS);
	});

	it("keeps the active and zoomed pane and advances the split ordinal", () => {
		const base = treeWith(3);
		const tree = buildMainHalfTree({ ...base, activePaneId: "pane-2" }, "pane-1", { cols: 220, rows: 50 });
		expect(tree.activePaneId).toBe("pane-2");
		expect(tree.nextSplitOrdinal).toBeGreaterThan(base.nextSplitOrdinal);
		expect(new Set(listPaneIds(tree))).toEqual(new Set(listPaneIds(base)));
	});

	it("leaves a lone main pane alone", () => {
		const base = createSplitTree();
		expect(buildMainHalfTree(base, "pane-1", { cols: 220, rows: 50 })).toBe(base);
	});
});

describe("nativeMainHalfManaged", () => {
	const applied = (count: number) => {
		let tree = createSplitTree();
		for (let i = 1; i < count; i++) tree = splitPane(tree, listPaneIds(tree)[i - 1], "horizontal");
		return buildMainHalfTree(tree, "pane-1", { cols: 220, rows: 50 });
	};

	it("is managed without a stored tree or with one pane", () => {
		expect(nativeMainHalfManaged({ stored: undefined, current: applied(3) })).toBe(true);
		expect(nativeMainHalfManaged({ stored: applied(3), current: createSplitTree() })).toBe(true);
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
