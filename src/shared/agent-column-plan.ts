/**
 * Where an extra agent pane goes: first one splits the main pane, later ones the
 * bottom of the last column (rows re-cut equal); a column too short for that
 * opens a new column instead, when the window is wide enough.
 */

import { PANE_SPLIT_MIN_COLS, PANE_SPLIT_MIN_ROWS } from "./pane-split-plan";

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
			/** Widths to set, left to right, after the split: the main pane, then every old column. */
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
}

/** Cells split evenly; the remainder goes to the first ones. */
function evenShares(total: number, count: number): number[] {
	const base = Math.floor(total / count);
	const extra = total - base * count;
	return Array.from({ length: count }, (_, i) => base + (i < extra ? 1 : 0));
}

function groupColumns(panes: AgentColumnPane[]): AgentColumnPane[][] {
	const byLeft = new Map<number, AgentColumnPane[]>();
	for (const pane of panes) byLeft.set(pane.left, [...(byLeft.get(pane.left) ?? []), pane]);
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

	const mainWidth = Math.floor((windowCols - separator) / 2);
	const widths = evenShares(windowCols - mainWidth - (columns.length + 1) * separator, columns.length + 1);
	if (widths[widths.length - 1] < PANE_SPLIT_MIN_COLS) return { ...stack, squeezed: true };
	return {
		kind: "column",
		target: bottom.paneId,
		orientation: "horizontal",
		widths: [mainPaneId, ...columns.map((column) => column[0].paneId)].map((paneId, i) => ({
			paneId,
			width: i === 0 ? mainWidth : widths[i - 1],
		})),
	};
}
