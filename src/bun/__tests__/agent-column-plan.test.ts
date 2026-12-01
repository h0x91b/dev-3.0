/**
 * agent-column-plan — where an extra agent pane goes.
 *
 * What must hold: the first extra agent splits the main pane to the right; later
 * ones split the bottom pane of the LAST column and the column is cut into equal
 * rows (remainder to the top); a column that would drop below the usable row
 * height opens a new column instead, unless that column would be too narrow.
 */
import { describe, it, expect } from "vitest";
import {
	agentColumnShapeIssue,
	nativeColumnChainIssue,
	planAgentColumnSplit,
	planLocalAgentSplit,
	planWidthResizes,
	type AgentColumnPane,
} from "../../shared/agent-column-plan";
import { planAuxiliarySplit, splitCells } from "../../shared/pane-split-plan";
import { createSplitTree, splitPane } from "../../shared/split-tree";
import { PANE_SPLIT_MIN_ROWS } from "../../shared/pane-split-plan";

const WINDOW_ROWS = 50;

/** `count` panes stacked in one column at `left`, equal rows over the full window height. */
function column(left: number, width: number, ids: string[], rows = WINDOW_ROWS): AgentColumnPane[] {
	const each = Math.floor((rows - (ids.length - 1)) / ids.length);
	return ids.map((paneId, i) => {
		const top = i * (each + 1);
		return { paneId, left, width, top, height: i === ids.length - 1 ? rows - top : each };
	});
}

const plan = (panes: AgentColumnPane[], windowCols?: number) =>
	planAgentColumnSplit({ mainPaneId: "%0", panes, separator: 1, windowCols });

describe("planAgentColumnSplit", () => {
	it("splits the main pane to the right, half and half, for the first extra agent", () => {
		expect(plan([], 200)).toEqual({ kind: "first", target: "%0", orientation: "horizontal", size: "50%" });
	});

	it("splits the bottom pane of the column vertically for the second agent", () => {
		const result = plan(column(100, 100, ["%1"]), 200);
		expect(result).toMatchObject({ kind: "stack", target: "%1", orientation: "vertical", order: ["%1"], squeezed: false });
	});

	it("takes the bottom pane by position, not by the order the panes are given in", () => {
		const panes = column(100, 100, ["%1", "%2", "%3"]).reverse();
		expect(plan(panes, 200)).toMatchObject({ kind: "stack", target: "%3", order: ["%1", "%2", "%3"] });
	});

	it("cuts the column into equal rows with the remainder on the top rows", () => {
		const result = plan(column(100, 100, ["%1", "%2"]), 200);
		if (result.kind !== "stack") throw new Error("expected a stack");
		// 50 rows - 2 dividers = 48 for 3 rows.
		expect(result.heights).toEqual([16, 16, 16]);
		const odd = plan(column(100, 100, ["%1"], 49), 200);
		if (odd.kind !== "stack") throw new Error("expected a stack");
		// 49 rows - 1 divider = 48; the new row is one of two.
		expect(odd.heights).toEqual([24, 24]);
		const remainder = planAgentColumnSplit({ mainPaneId: "%0", panes: column(100, 100, ["%1", "%2"], 51), separator: 1, windowCols: 200 });
		if (remainder.kind !== "stack") throw new Error("expected a stack");
		expect(remainder.heights).toEqual([17, 16, 16]);
		expect(remainder.heights.reduce((sum, h) => sum + h, 0) + 2).toBe(51);
	});

	it("opens a second column when equal rows would drop below the minimum", () => {
		// Five rows of 9 fit, the sixth would give 7.
		const five = plan(column(100, 100, ["%1", "%2", "%3", "%4"]), 200);
		expect(five.kind).toBe("stack");
		const six = plan(column(100, 100, ["%1", "%2", "%3", "%4", "%5"]), 200);
		expect(six.kind).toBe("column");
	});

	it("targets the last column, spans it full height, and restores the widths left to right", () => {
		const result = plan(column(100, 100, ["%1", "%2", "%3", "%4", "%5"]), 200);
		if (result.kind !== "column") throw new Error("expected a new column");
		expect(result.target).toBe("%5");
		expect(result.orientation).toBe("horizontal");
		// main = floor(199 / 2); 200 - 99 - 2 dividers = 99 over two columns.
		// The split opens the column at its final width, so nothing old is crushed.
		expect(result.newWidth).toBe(49);
		expect(result.widths).toEqual([
			{ paneId: "%0", width: 99 },
			{ paneId: "%1", width: 50 },
		]);
	});

	it("keeps a widened main pane when the columns still have room", () => {
		const input = { mainPaneId: "%0", panes: column(141, 59, ["%1", "%2", "%3", "%4", "%5"]), separator: 1, windowCols: 280, mainWidth: 140 };
		const result = planAgentColumnSplit(input);
		if (result.kind !== "column") throw new Error("expected a new column");
		// 280 - 140 - 2 dividers = 138 for two columns.
		expect(result.widths[0]).toEqual({ paneId: "%0", width: 140 });
		expect(result.newWidth).toBe(69);
	});

	it("shrinks a widened main pane only as far as every column keeps the minimum width", () => {
		const input = { mainPaneId: "%0", panes: column(141, 59, ["%1", "%2", "%3", "%4", "%5"]), separator: 1, windowCols: 200, mainWidth: 140 };
		const result = planAgentColumnSplit(input);
		if (result.kind !== "column") throw new Error("expected a new column");
		// Two columns of at least 40 plus two dividers leave 118 for main.
		expect(result.widths[0].width).toBe(118);
		expect(result.newWidth).toBe(40);
	});

	it("opens a column beside a main pane the user narrowed below the minimum, and leaves it alone", () => {
		const input = { mainPaneId: "%0", panes: column(36, 184, ["%1", "%2", "%3", "%4", "%5"]), separator: 1, windowCols: 220, mainWidth: 35 };
		const result = planAgentColumnSplit(input);
		if (result.kind !== "column") throw new Error("expected a new column");
		expect(result.widths[0]).toEqual({ paneId: "%0", width: 35 });
		// 220 - 35 - 2 dividers = 183 over two columns.
		expect(result.newWidth).toBe(91);
	});

	it("keeps squeezing when even the bounded main pane would fall below the minimum", () => {
		const input = { mainPaneId: "%0", panes: column(101, 59, ["%1", "%2", "%3", "%4", "%5"]), separator: 1, windowCols: 120, mainWidth: 100 };
		expect(planAgentColumnSplit(input)).toMatchObject({ kind: "stack", squeezed: true });
	});

	it("fills the new column top to bottom by the same rule", () => {
		const panes = [...column(100, 50, ["%1", "%2", "%3", "%4", "%5"]), ...column(151, 49, ["%6"])];
		expect(plan(panes, 200)).toMatchObject({ kind: "stack", target: "%6", order: ["%6"] });
	});

	it("keeps squeezing the last column when a new column would be narrower than the minimum", () => {
		const panes = column(100, 100, ["%1", "%2", "%3", "%4", "%5"]);
		const result = plan(panes, 120);
		expect(result).toMatchObject({ kind: "stack", target: "%5", squeezed: true });
		if (result.kind !== "stack") throw new Error("expected a stack");
		expect(result.heights[result.heights.length - 1]).toBeLessThan(PANE_SPLIT_MIN_ROWS);
	});

	it("never opens a column without a window width (native SplitTree)", () => {
		const result = plan(column(0.5, 0.5, ["%1", "%2", "%3", "%4", "%5"]));
		expect(result.kind).toBe("stack");
	});

	it("gives the same columns whether the panes came one by one or were all there already", () => {
		// Replaying the spawns one at a time, as wake does, must land where spawning did.
		let panes: AgentColumnPane[] = [];
		const opened: string[] = [];
		for (let n = 1; n <= 8; n++) {
			const result = plan(panes, 200);
			opened.push(result.kind);
			const id = `%${n}`;
			if (result.kind === "first") panes = column(100, 100, [id]);
			else if (result.kind === "stack") panes = [...panes.filter((p) => p.left !== panes[panes.length - 1].left), ...column(panes[panes.length - 1].left, panes[panes.length - 1].width, [...result.order, id])];
			else panes = [...panes.map((p) => ({ ...p, width: 50 })), ...column(151, 49, [id])];
		}
		expect(opened).toEqual(["first", "stack", "stack", "stack", "stack", "column", "stack", "stack"]);
	});
});

describe("planWidthResizes", () => {
	/** Replays the resizes on a row of panes: a border move changes only its two neighbours. */
	function replay(current: number[], resizes: { index: number; width: number }[]): number[][] {
		const widths = [...current];
		const states = [[...widths]];
		for (const { index, width } of resizes) {
			widths[index + 1] -= width - widths[index];
			widths[index] = width;
			states.push([...widths]);
		}
		return states;
	}

	it.each([
		["200 columns, third column", [74, 75, 49], [99, 50, 49]],
		["280 columns, third column", [115, 58, 58, 46], [139, 46, 46, 46]],
		["a pane that must grow and one that must shrink", [60, 90, 49], [80, 70, 49]],
	])("reaches the target and never takes a pane below its target or start width: %s", (_name, current, target) => {
		const states = replay(current, planWidthResizes(current, target, 1));
		expect(states[states.length - 1]).toEqual(target);
		for (const state of states) state.forEach((width, i) => expect(width).toBeGreaterThanOrEqual(Math.min(current[i], target[i])));
	});

	it("does nothing when the widths already match", () => {
		expect(planWidthResizes([99, 50, 49], [99, 50, 49], 1)).toEqual([]);
	});
});

describe("agentColumnShapeIssue", () => {
	const main = { paneId: "%0", left: 0, top: 0, width: 99, height: 50 };
	const shape = (panes: AgentColumnPane[], overrides: { main?: AgentColumnPane } = {}) =>
		agentColumnShapeIssue({ main: overrides.main ?? main, panes, window: { cols: 200, rows: 50 }, separator: 1, tolerance: 0 });

	it("accepts the layout the managed resizes build, with one or two columns", () => {
		expect(shape([])).toBeNull();
		expect(shape(column(100, 100, ["%1", "%2", "%3"]))).toBeNull();
		const narrowMain = { ...main, width: 99 };
		expect(shape([...column(100, 50, ["%1", "%2"]), ...column(151, 49, ["%3"])], { main: narrowMain })).toBeNull();
	});

	it("rejects Tiled-like geometry where the main pane is not full height", () => {
		const tiled = [
			{ paneId: "%1", left: 100, top: 0, width: 100, height: 24 },
			{ paneId: "%2", left: 0, top: 25, width: 99, height: 25 },
			{ paneId: "%3", left: 100, top: 25, width: 100, height: 25 },
		];
		expect(shape(tiled, { main: { ...main, height: 24 } })).toMatch(/main pane/);
	});

	it("rejects a main pane that is not at the left edge", () => {
		expect(shape(column(100, 100, ["%1"]), { main: { ...main, left: 5 } })).toMatch(/main pane/);
	});

	it("rejects a gap between column panes or above the window's bottom", () => {
		const gap = column(100, 100, ["%1", "%2"]);
		gap[1] = { ...gap[1], top: gap[1].top + 3 };
		expect(shape(gap)).toMatch(/gap/);
		expect(shape([{ paneId: "%1", left: 100, top: 0, width: 100, height: 20 }])).toMatch(/bottom/);
	});

	it("rejects columns that do not follow the main pane edge to edge, or differ in width", () => {
		expect(shape(column(120, 80, ["%1"]))).toMatch(/edge to edge/);
		const uneven = column(100, 100, ["%1", "%2"]);
		uneven[1] = { ...uneven[1], width: 60 };
		expect(shape(uneven)).toMatch(/width/);
		expect(shape(column(100, 80, ["%1"]))).toMatch(/right edge/);
	});

	it("tolerates rounding noise on native fractions", () => {
		const panes = [
			{ paneId: "a", left: 0.5, top: 0, width: 0.5, height: 1 / 3 },
			{ paneId: "b", left: 0.5 + 1e-12, top: 1 / 3, width: 0.5, height: 2 / 3 },
		];
		expect(agentColumnShapeIssue({ main: { paneId: "m", left: 0, top: 0, width: 0.5, height: 1 }, panes, window: { cols: 1, rows: 1 }, separator: 0, tolerance: 1e-9 })).toBeNull();
	});
});

describe("nativeColumnChainIssue", () => {
	/** main | a column of `count` panes, each split off the one above. */
	function chain(count: number) {
		let tree = createSplitTree();
		const ids: string[] = [];
		for (let i = 0; i < count; i++) {
			tree = splitPane(tree, i === 0 ? "pane-1" : ids[i - 1], i === 0 ? "horizontal" : "vertical");
			ids.push(tree.activePaneId);
		}
		return { tree, ids };
	}

	it("accepts the right-nested chain the splits build", () => {
		const { tree, ids } = chain(4);
		expect(nativeColumnChainIssue(tree, ids)).toBeNull();
		expect(nativeColumnChainIssue(chain(1).tree, chain(1).ids)).toBeNull();
	});

	it("rejects the balanced subtree of the Main vertical preset", () => {
		let { tree, ids } = chain(2);
		tree = splitPane(tree, ids[1], "vertical");
		const d = tree.activePaneId;
		tree = splitPane(tree, ids[0], "vertical");
		const c = tree.activePaneId;
		// main | V(V(a, c), V(b, d)); the column top to bottom is a, c, b, d.
		expect(nativeColumnChainIssue(tree, [ids[0], c, ids[1], d])).toMatch(/other than the rest/);
	});

	it("rejects a split that is not vertical, such as a shell split off an agent", () => {
		const { tree, ids } = chain(3);
		const withShell = splitPane(tree, ids[1], "horizontal");
		expect(nativeColumnChainIssue(withShell, ids)).not.toBeNull();
	});
});

describe("planLocalAgentSplit", () => {
	const agent = (paneId: string, cols: number, rows: number, order: number) => ({ paneId, cols, rows, order });

	it("halves the main pane for the first agent", () => {
		expect(planLocalAgentSplit({ mainPaneId: "%0", agents: [], separator: 1 })).toEqual({ target: "%0", orientation: "horizontal", size: "50%" });
	});

	it("halves the biggest agent pane that still makes two usable panes", () => {
		const plan = planLocalAgentSplit({ mainPaneId: "%0", agents: [agent("%1", 100, 10, 0), agent("%2", 100, 30, 1)], separator: 1 });
		expect(plan.target).toBe("%2");
	});

	it("uses the least bad split when nothing fits the minimum", () => {
		const agents = [agent("%1", 30, 6, 0), agent("%2", 30, 9, 1)];
		const refused = planAuxiliarySplit(agents, ["horizontal", "vertical"], 1);
		if (refused.kind !== "no-room" || !refused.closest) throw new Error("expected a refused plan with a closest option");
		expect(planLocalAgentSplit({ mainPaneId: "%0", agents, separator: 1 })).toEqual({ target: refused.closest.paneId, orientation: refused.closest.orientation, size: "" });
	});

	it("splits a wide but very short pane side by side, not into zero-row halves", () => {
		const plan = planLocalAgentSplit({ mainPaneId: "%0", agents: [agent("%1", 59, 2, 0), agent("%2", 59, 2, 1)], separator: 1 });
		expect(plan.orientation).toBe("horizontal");
	});

	it("splits the biggest pane every time, not the last one, over five spawns beside a foreign pane", () => {
		let agents = [agent("%1", 100, 40, 0)];
		const rowsAfter: number[][] = [];
		for (let n = 2; n <= 6; n++) {
			const plan = planLocalAgentSplit({ mainPaneId: "%0", agents, separator: 1 });
			const area = (a: { cols: number; rows: number }) => a.cols * a.rows;
			const target = agents.find((a) => a.paneId === plan.target)!;
			expect(area(target)).toBe(Math.max(...agents.map(area)));
			const { kept, added } = splitCells(target, plan.orientation, 1);
			agents = [...agents.filter((a) => a !== target), { ...target, ...kept }, agent(`%${n}`, added.cols, added.rows, n)];
			rowsAfter.push(agents.map((a) => a.rows).sort((x, y) => y - x));
		}
		// The old rule (always halve the last pane) left 20/10/5/2/2.
		expect(rowsAfter[rowsAfter.length - 1]).not.toEqual([20, 10, 5, 2, 2]);
		expect(Math.min(...rowsAfter[rowsAfter.length - 1])).toBeGreaterThanOrEqual(8);
	});
});
