/**
 * Where an extra agent pane goes: first one splits the main pane, later ones the
 * bottom of the last column (rows re-cut equal); a column too short for that
 * opens a new column instead, when the window is wide enough.
 */

import { PANE_SPLIT_MIN_COLS, PANE_SPLIT_MIN_ROWS, planAuxiliarySplit, type PaneSplitCandidate } from "./pane-split-plan";
import { listPaneIds, splitCreatedBySplitting, type SplitOrientation, type SplitTree } from "./split-tree";

export interface AgentColumnPane {
	paneId: string;
	/** Distance from the left and the top of the window. */
	left: number;
	top: number;
	width: number;
	height: number;
}

export type AgentColumnPlan =
	| { kind: "first"; target: string; orientation: "horizontal"; size: string }
	| {
			kind: "stack";
			target: string;
			orientation: "vertical";
			/** The last column's panes top to bottom, before the new pane joins at the bottom. */
			order: string[];
			/** Row heights top to bottom after the split, the new pane included. */
			heights: number[];
			/** Rows are below the usable minimum, but no new column fits either. */
			squeezed: boolean;
	  }
	| {
			kind: "column";
			target: string;
			orientation: "horizontal";
			/** Width of the new column: the split opens it at exactly this size, so no old pane is crushed. */
			newWidth: number;
			/** Final widths, left to right: the main pane, then every old column. */
			widths: { paneId: string; width: number }[];
	  };

export interface AgentColumnInput {
	mainPaneId: string;
	/** Every extra agent pane that exists. Panes sharing `left` form one column. */
	panes: AgentColumnPane[];
	/** The cells one divider takes: 1 in tmux, 0 in the native SplitTree. */
	separator: number;
	/** Window width in cells. Without it the column never overflows (native). */
	windowCols?: number;
	/** The main pane's current width, which a new column keeps unless the columns need the room. */
	mainWidth?: number;
}

/** Cells split evenly; the remainder goes to the first ones. */
function evenShares(total: number, count: number): number[] {
	const base = Math.floor(total / count);
	const extra = total - base * count;
	return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

function groupColumns(panes: AgentColumnPane[]): AgentColumnPane[][] {
	const byLeft = new Map<number, AgentColumnPane[]>();
	for (const pane of panes) {
		const key = Math.round(pane.left * 1e6) / 1e6;
		byLeft.set(key, [...(byLeft.get(key) ?? []), pane]);
	}
	return [...byLeft.entries()]
		.sort(([a], [b]) => a - b)
		.map(([, column]) => column.sort((a, b) => a.top - b.top));
}

export function planAgentColumnSplit(input: AgentColumnInput): AgentColumnPlan {
	const { mainPaneId, panes, separator, windowCols } = input;
	if (panes.length === 0) return { kind: "first", target: mainPaneId, orientation: "horizontal", size: "50%" };

	const columns = groupColumns(panes);
	const last = columns[columns.length - 1];
	const bottom = last[last.length - 1];
	const rows = last.length + 1;
	const heights = evenShares(bottom.top + bottom.height - last[0].top - last.length * separator, rows);
	const stack: AgentColumnPlan = {
		kind: "stack",
		target: bottom.paneId,
		orientation: "vertical",
		order: last.map((pane) => pane.paneId),
		heights,
		squeezed: false,
	};
	if (heights[heights.length - 1] >= PANE_SPLIT_MIN_ROWS || windowCols === undefined) return stack;

	// Main keeps its width, shrunk only as far as every column (old and new) still gets the minimum.
	const count = columns.length + 1;
	const roomForMain = windowCols - count * separator - count * PANE_SPLIT_MIN_COLS;
	const mainWidth = Math.min(input.mainWidth ?? Math.floor((windowCols - separator) / 2), roomForMain);
	// A main the user narrowed below the minimum keeps its width; only a lack of room for the columns squeezes.
	if (roomForMain < Math.min(input.mainWidth ?? PANE_SPLIT_MIN_COLS, PANE_SPLIT_MIN_COLS)) return { ...stack, squeezed: true };
	const widths = evenShares(windowCols - mainWidth - count * separator, count);
	return {
		kind: "column",
		target: bottom.paneId,
		orientation: "horizontal",
		newWidth: widths[widths.length - 1],
		widths: [mainPaneId, ...columns.map((column) => column[0].paneId)].map((paneId, i) => ({
			paneId,
			width: i === 0 ? mainWidth : widths[i - 1],
		})),
	};
}

/**
 * The resizes taking side-by-side panes from `current` to `target` widths without
 * crushing a neighbour: borders moving right go first (right to left), then left.
 */
export function planWidthResizes(current: number[], target: number[], separator: number): { index: number; width: number }[] {
	const borders = (widths: number[]) => widths.reduce<number[]>((acc, w, i) => [...acc, (acc[i - 1] ?? -separator) + w + separator], []);
	const at = borders(current);
	const goal = borders(target);
	const resizes: { index: number; width: number }[] = [];
	const move = (index: number) => {
		const left = at[index - 1] ?? -separator;
		resizes.push({ index, width: goal[index] - left - separator });
		at[index] = goal[index];
	};
	const last = current.length - 1;
	for (let i = last - 1; i >= 0; i--) if (goal[i] > at[i]) move(i);
	for (let i = 0; i < last; i++) if (goal[i] < at[i]) move(i);
	return resizes;
}

export interface AgentColumnShapeInput {
	main: AgentColumnPane;
	/** Every extra agent pane in the window. */
	panes: AgentColumnPane[];
	/** The window in the same units as the panes: cells on tmux, 1x1 on native. */
	window: { cols: number; rows: number };
	separator: number;
	/** How far two edges may differ and still be the same edge: 0 on tmux, rounding noise on native. */
	tolerance: number;
}

/**
 * Why the layout is not the main-then-columns shape the managed resizes handle, or
 * null: main full height at the left edge, columns edge to edge, no gaps.
 */
export function agentColumnShapeIssue(input: AgentColumnShapeInput): string | null {
	const { main, panes, window, separator, tolerance } = input;
	const same = (a: number, b: number) => Math.abs(a - b) <= tolerance;
	if (!same(main.left, 0) || !same(main.top, 0) || !same(main.height, window.rows)) return "the main pane does not span the window's full height at the left edge";
	let edge = main.left + main.width + separator;
	for (const column of groupColumns(panes)) {
		if (!same(column[0].left, edge)) return "the agent columns do not follow the main pane edge to edge";
		if (column.some((pane) => !same(pane.width, column[0].width))) return "the panes of an agent column differ in width";
		let top = 0;
		for (const pane of column) {
			if (!same(pane.top, top)) return "the panes of an agent column are not stacked without a gap";
			top = pane.top + pane.height + separator;
		}
		if (!same(top - separator, window.rows)) return "an agent column does not reach the bottom of the window";
		edge = column[0].left + column[0].width + separator;
	}
	return same(edge - separator, window.cols) || panes.length === 0 ? null : "the agent columns do not reach the right edge of the window";
}

/**
 * Why the native tree is not the right-nested chain `equalizeNativeColumn` expects,
 * or null: each column pane's own split is vertical and holds exactly the panes below it.
 * `column` is top to bottom.
 */
export function nativeColumnChainIssue(tree: SplitTree, column: string[]): string | null {
	for (let i = 0; i < column.length - 1; i++) {
		const split = splitCreatedBySplitting(tree, column[i]);
		if (!split || split.orientation !== "vertical") return `the split below ${column[i]} is not a vertical split`;
		const below = new Set(listPaneIds({ ...tree, root: split.second }));
		const expected = column.slice(i + 1);
		if (below.size !== expected.length || expected.some((id) => !below.has(id))) return `the split below ${column[i]} holds panes other than the rest of the column`;
	}
	return null;
}

export interface LocalAgentSplit {
	target: string;
	orientation: SplitOrientation;
	size: string;
}

/**
 * Where an agent goes when the layout cannot be re-cut: the first one halves the main
 * pane; later ones halve the biggest agent pane that still makes two usable panes
 * (the `dev3 pane run` rule). Past the minimum, the least bad split is used anyway.
 */
export function planLocalAgentSplit(input: { mainPaneId: string; agents: PaneSplitCandidate[]; separator: number }): LocalAgentSplit {
	const { mainPaneId, agents, separator } = input;
	if (agents.length === 0) return { target: mainPaneId, orientation: "horizontal", size: "50%" };
	const plan = planAuxiliarySplit(agents, ["horizontal", "vertical"], separator);
	if (plan.kind === "split") return { target: plan.paneId, orientation: plan.orientation, size: "" };
	if (plan.closest) return { target: plan.closest.paneId, orientation: plan.closest.orientation, size: "" };
	const biggest = [...agents].sort((a, b) => b.cols * b.rows - a.cols * a.rows || a.order - b.order)[0];
	return { target: biggest.paneId, orientation: "vertical", size: "" };
}
