/**
 * main-half-layout (pure part) — main keeps the left half at full height; every
 * other pane shares the right half as equal rows, cut into columns only when rows
 * would drop below the minimum. Also: the tmux layout string and checksum, the
 * "did the user rearrange this?" check and the native tree.
 */
import { describe, it, expect } from "vitest";
import { chooseCycleArrangement, mainHalfLayoutManaged, nativeMainHalfManaged, parseLayoutCells, planMainHalfGrid, planMainHalfLayout, type MainHalfArrangement } from "../../shared/main-half-layout";
import { buildMainHalfTree } from "../../shared/split-tree-layouts";
import { createSplitTree, getPaneRects, listPaneIds, splitPane, type SplitTree } from "../../shared/split-tree";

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

describe("planMainHalfLayout on a 332x93 window", () => {
	it("main + 3 on the right: main 166, three rows 31/30/30, all 165 wide", () => {
		const plan = mustPlan({ width: 332, height: 93, paneIds: ids(4) });
		expect(sizeOf(plan, "%0")).toBe("166x93");
		expect(["%1", "%2", "%3"].map((id) => sizeOf(plan, id))).toEqual(["165x31", "165x30", "165x30"]);
		expect(plan.rects.get("%2")).toMatchObject({ left: 167, top: 32 });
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

	it("does not fit when a row would get no cell at all", () => {
		expect(planMainHalfGrid({ cols: 221, rows: 24, others: 30, separator: 1 })).toBeNull();
		expect(planMainHalfLayout({ width: 120, height: 20, paneIds: ids(12) })).toBeNull();
		expect(planMainHalfGrid({ cols: 120, rows: 20, others: 11, separator: 0 })).not.toBeNull();
		expect(planMainHalfGrid({ cols: 120, rows: 10, others: 11, separator: 0 })).toBeNull();
	});

	it("round-trips through the parser, ids and cells intact", () => {
		const plan = mustPlan({ width: 332, height: 93, paneIds: ids(13) });
		const parsed = parseLayoutCells(plan.layout)!;
		expect(parsed.width).toBe(332);
		expect(parsed.height).toBe(93);
		expect(parsed.panes).toEqual(plan.rects);
	});
});

describe("mainHalfLayoutManaged", () => {
	const window = (count: number, width = 332, height = 93) => mustPlan({ width, height, paneIds: ids(count) }).layout;

	it("is manual when dev3 never cut the window, managed when one pane is left", () => {
		expect(mainHalfLayoutManaged({ stored: "", current: window(4) })).toBe(false);
		expect(mainHalfLayoutManaged({ stored: "", current: window(1) })).toBe(true);
		expect(mainHalfLayoutManaged({ stored: window(4), current: window(1) })).toBe(true);
	});

	it("is manual after the user dragged a divider", () => {
		const dragged = "0000,332x93,0,0{150x93,0,0,0,181x93,151,0[181x31,151,0,1,181x30,151,32,2,181x30,151,63,3]}";
		expect(mainHalfLayoutManaged({ stored: window(4), current: dragged })).toBe(false);
	});

	it("is manual after the user split a pane by hand", () => {
		const split = "0000,332x93,0,0{166x93,0,0,0,165x93,167,0[165x46,167,0,1,165x46,167,47,9]}";
		expect(mainHalfLayoutManaged({ stored: window(2), current: split })).toBe(false);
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
});

describe("nativeMainHalfManaged", () => {
	const applied = (count: number) => {
		let tree = createSplitTree();
		for (let i = 1; i < count; i++) tree = splitPane(tree, listPaneIds(tree)[i - 1], "horizontal");
		return mustTree(tree, "pane-1", { cols: 220, rows: 50 });
	};

	it("is manual after the user dragged a divider", () => {
		const stored = applied(3);
		const root = stored.root.type === "split" ? { ...stored.root, ratio: 0.3 } : stored.root;
		expect(nativeMainHalfManaged({ stored, current: { ...stored, root } })).toBe(false);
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
});
