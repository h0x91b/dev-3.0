/**
 * Where an extra agent pane lands: columns right of the main pane, rows of equal
 * height, on both backends. Anchors are explicit pane ids, never focus.
 */

import { getPaneRects, setSplitRatio, splitCreatedBySplitting, type SplitTree } from "../shared/split-tree";
import {
	agentColumnShapeIssue,
	nativeColumnChainIssue,
	planAgentColumnSplit,
	planLocalAgentSplit,
	planWidthResizes,
	type AgentColumnPane,
} from "../shared/agent-column-plan";
import type { PaneSplitCandidate } from "../shared/pane-split-plan";
import { DEFAULT_PTY_SIZE } from "../shared/terminal-size";
import { splitTaskPane, type AuxPaneHandle, type SplitTaskPaneSpec } from "./task-aux-panes";
import { nativeTaskPaneLayout, nativeTaskPanesState, setNativeTaskPaneLayout } from "./native-task-panes";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { AGENT_COLUMN_LAYOUT_FORMAT, WINDOW_SIZE_FORMAT, parseWindowLayout, taskSessionName, tmux, TmuxError } from "./tmux";
import { createLogger } from "./logger";

const log = createLogger("agent-column");

export interface AgentColumnSplitSpec extends Omit<SplitTaskPaneSpec, "placement" | "size" | "tmuxTarget" | "nativeAnchor" | "full"> {
	/** The task's main agent pane; null when it is not known. */
	mainPaneId: string | null;
	/** The extra agent panes that already exist, oldest first; only a tie between equal panes to split follows this order. */
	columnPaneIds: string[];
}

/**
 * The ratio each split of a right-nested column chain needs for equal panes:
 * split `i` gives its first child `1 / (count - i)`. 3 panes: 1/3 then 1/2.
 */
export function nativeColumnRatios(count: number): number[] {
	return Array.from({ length: Math.max(0, count - 1) }, (_, i) => 1 / (count - i));
}

/**
 * Even out a native column. `anchors[i]` is the pane split to open the column's
 * next pane. Throws instead of publishing a guess when a split is gone.
 */
export async function equalizeNativeColumn(taskId: string, anchors: string[]): Promise<void> {
	const tree = await nativeTaskPaneLayout(taskId);
	if (!tree) throw new Error("the task's native pane layout could not be read back");
	const ratios = nativeColumnRatios(anchors.length + 1);
	let equalized = tree;
	anchors.forEach((anchor, i) => {
		const split = splitCreatedBySplitting(equalized, anchor);
		if (!split) throw new Error(`the split opened off ${anchor} is no longer in the layout`);
		equalized = setSplitRatio(equalized, split.id, ratios[i]);
	});
	await setNativeTaskPaneLayout(taskId, equalized);
}

/** Open one extra agent pane in the task's column, on whichever backend the task runs. */
export async function splitAgentColumnPane(spec: AgentColumnSplitSpec): Promise<AuxPaneHandle> {
	return taskTerminalBackendIdentity(spec.task) === "native" ? splitNativeColumn(spec) : splitTmuxColumn(spec);
}

/** The old placement: split whatever pane is active, on its right. */
function splitBesideActivePane(spec: AgentColumnSplitSpec, reason: string): Promise<AuxPaneHandle> {
	log.warn("Agent column anchor not found — splitting the active pane instead", { taskId: spec.task.id.slice(0, 8), reason });
	const { mainPaneId: _main, columnPaneIds: _column, ...launch } = spec;
	return splitTaskPane({ ...launch, placement: "right", size: "" });
}

/**
 * A layout the managed resizes cannot handle: one plain split, no resizes. The first
 * agent halves the main pane; later ones halve the biggest agent pane (`pane run` rule).
 */
function splitLocally(spec: AgentColumnSplitSpec, mainPaneId: string, agents: PaneSplitCandidate[], reason: string): Promise<AuxPaneHandle> {
	log.info("Agent column left as a local split", { taskId: spec.task.id.slice(0, 8), reason });
	const { mainPaneId: _main, columnPaneIds: _column, ...launch } = spec;
	const { target, orientation, size } = planLocalAgentSplit({ mainPaneId, agents, separator: taskTerminalBackendIdentity(spec.task) === "native" ? 0 : 1 });
	return splitTaskPane({
		...launch,
		placement: orientation === "horizontal" ? "right" : "below",
		size,
		tmuxTarget: target,
		nativeAnchor: target,
	});
}

async function splitTmuxColumn(spec: AgentColumnSplitSpec): Promise<AuxPaneHandle> {
	const { mainPaneId, columnPaneIds, ...launch } = spec;
	const { task, socket } = launch;
	let rows;
	try {
		rows = await tmux.listPanes(AGENT_COLUMN_LAYOUT_FORMAT, { target: taskSessionName(task.id), scope: "session", socket });
	} catch (err) {
		if (err instanceof TmuxError) return splitBesideActivePane(spec, `tmux could not list the panes: ${err.stderr || err.message}`);
		throw err;
	}
	// A zoomed pane reports the whole window; `window_layout` still holds its real cell.
	rows = rows.map((row) => ({ ...row, ...(row.zoomed ? parseWindowLayout(row.layout).get(row.paneId) : undefined) }));
	const main = mainPaneId ? rows.find((row) => row.paneId === mainPaneId && !row.dead) : undefined;
	if (!main) return splitBesideActivePane(spec, "the main pane is not alive");

	// Dead panes still take space, so they count as foreign unless they are not in the window at all.
	const inWindow = rows.filter((row) => row.windowId === main.windowId);
	const live = new Set(inWindow.filter((row) => !row.dead).map((row) => row.paneId));
	const liveColumn = columnPaneIds.filter((paneId) => live.has(paneId));
	const agents: PaneSplitCandidate[] = liveColumn.map((paneId) => {
		const row = inWindow.find((r) => r.paneId === paneId)!;
		return { paneId, cols: row.width, rows: row.height, order: columnPaneIds.indexOf(paneId) };
	});
	// With `pane-border-status top` row 0 is a title bar, so measure from the topmost pane.
	const topEdge = Math.min(...inWindow.map((row) => row.top));
	const panes: AgentColumnPane[] = inWindow
		.filter((row) => liveColumn.includes(row.paneId))
		.map(({ paneId, left, top, width, height }) => ({ paneId, left, top: top - topEdge, width, height }));
	const windowCols = Math.max(...inWindow.map((row) => row.left + row.width));
	const issue = inWindow.some((row) => row.paneId !== main.paneId && !liveColumn.includes(row.paneId))
		? "the window holds a non-agent or dead pane"
		: inWindow.some((row) => row.zoomed)
			? "the window is zoomed"
			: agentColumnShapeIssue({
					main: { paneId: main.paneId, left: main.left, top: main.top - topEdge, width: main.width, height: main.height },
					panes,
					window: { cols: windowCols, rows: Math.max(...inWindow.map((row) => row.top + row.height)) - topEdge },
					separator: 1,
					tolerance: 0,
				});
	if (issue) return splitLocally(spec, main.paneId, agents, issue);
	const plan = planAgentColumnSplit({ mainPaneId: main.paneId, panes, separator: 1, windowCols, mainWidth: main.width });
	// Rows below the minimum and no room for a column: halve the biggest agent pane instead of the bottom row again.
	if (plan.kind === "stack" && plan.squeezed) return splitLocally(spec, main.paneId, agents, "the column is below the minimum row height and no new column fits");

	const handle = await splitTaskPane({
		...launch,
		placement: plan.kind === "stack" ? "below" : "right",
		size: plan.kind === "first" ? plan.size : plan.kind === "column" ? String(plan.newWidth) : "",
		tmuxTarget: plan.target,
		full: plan.kind === "column",
	});
	if (!handle.paneId) return handle;
	if (plan.kind === "stack") await resizeTmuxPanes(task.id, socket, plan.order.map((paneId, i) => ({ paneId, height: plan.heights[i] })));
	if (plan.kind === "column") await restoreColumnWidths(task.id, socket, plan.widths, plan.newWidth, handle.paneId);
	return handle;
}

/** Re-reads the widths the split left, then moves each border without crushing a neighbour. */
async function restoreColumnWidths(
	taskId: string,
	socket: string,
	targets: { paneId: string; width: number }[],
	newWidth: number,
	newPaneId: string,
): Promise<void> {
	try {
		const rows = await tmux.listPanes(AGENT_COLUMN_LAYOUT_FORMAT, { target: taskSessionName(taskId), scope: "session", socket });
		const ids = [...targets.map((target) => target.paneId), newPaneId];
		const current = ids.map((id) => rows.find((row) => row.paneId === id)?.width);
		if (current.some((width) => width === undefined)) throw new Error("a column pane is no longer in the window");
		const resizes = planWidthResizes(current as number[], [...targets.map((target) => target.width), newWidth], 1);
		await resizeTmuxPanes(taskId, socket, resizes.map(({ index, width }) => ({ paneId: ids[index], width })));
	} catch (err) {
		log.warn("Could not restore the agent column widths", { taskId: taskId.slice(0, 8), error: String(err) });
	}
}

/** In order: each resize moves the border after it; the last row or column takes the remainder. */
async function resizeTmuxPanes(taskId: string, socket: string, sizes: { paneId: string; width?: number; height?: number }[]): Promise<void> {
	for (const { paneId, ...size } of sizes) {
		try {
			await tmux.resizePane(paneId, size, { socket });
		} catch (err) {
			log.warn("Could not even out the agent columns", { taskId: taskId.slice(0, 8), paneId, error: String(err) });
			return;
		}
	}
}

async function splitNativeColumn(spec: AgentColumnSplitSpec): Promise<AuxPaneHandle> {
	const { mainPaneId, columnPaneIds, ...launch } = spec;
	const tree = await nativeTaskPaneLayout(launch.task.id);
	const rects = tree ? getPaneRects(tree) : null;
	if (!rects || !mainPaneId || !rects.has(mainPaneId)) return splitBesideActivePane(spec, "the main pane is not in the layout");

	const liveColumn = columnPaneIds.filter((paneId) => rects.has(paneId));
	const panes: AgentColumnPane[] = liveColumn.map((paneId) => {
		const { x, y, width, height } = rects.get(paneId)!;
		return { paneId, left: x, top: y, width, height };
	});
	const mainRect = rects.get(mainPaneId)!;
	const issue = [...rects.keys()].some((paneId) => paneId !== mainPaneId && !liveColumn.includes(paneId))
		? "the layout holds a non-agent pane"
		: agentColumnShapeIssue({
				main: { paneId: mainPaneId, left: mainRect.x, top: mainRect.y, width: mainRect.width, height: mainRect.height },
				panes,
				window: { cols: 1, rows: 1 },
				separator: 0,
				tolerance: 1e-9,
			}) ?? nativeChainIssue(tree!, panes);
	if (issue) return splitLocally(spec, mainPaneId, await nativeAgentCells(launch.task.id, tree!, mainPaneId, liveColumn, columnPaneIds), issue);
	// No window width here, so the plan never overflows into a second column.
	const plan = planAgentColumnSplit({ mainPaneId, panes, separator: 0 });

	const handle = await splitTaskPane({
		...launch,
		placement: plan.kind === "stack" ? "below" : "right",
		size: "",
		nativeAnchor: plan.target,
	});
	if (!handle.paneId) return handle;
	if (plan.kind === "stack") {
		try {
			await equalizeNativeColumn(launch.task.id, plan.order);
		} catch (err) {
			log.warn("Could not even out the native agent column", { taskId: launch.task.id.slice(0, 8), error: String(err) });
		}
	}
	return handle;
}

/** The one right-nested chain `equalizeNativeColumn` expects, in a single column. */
function nativeChainIssue(tree: SplitTree, panes: AgentColumnPane[]): string | null {
	if (new Set(panes.map((pane) => Math.round(pane.left * 1e6))).size > 1) return "the native layout has more than one agent column";
	return nativeColumnChainIssue(tree, [...panes].sort((a, b) => a.top - b.top).map((pane) => pane.paneId));
}

/** Cells of the live agent panes, scaled from the main pane's real size (as `dev3 pane run` does). */
async function nativeAgentCells(taskId: string, tree: SplitTree, mainPaneId: string, liveColumn: string[], columnPaneIds: string[]): Promise<PaneSplitCandidate[]> {
	const rects = getPaneRects(tree);
	const main = (await nativeTaskPanesState(taskId))?.panes.find((pane) => pane.paneId === mainPaneId);
	const mainRect = rects.get(mainPaneId)!;
	const gridCols = main && mainRect.width > 0 ? main.cols / mainRect.width : DEFAULT_PTY_SIZE.cols;
	const gridRows = main && mainRect.height > 0 ? main.rows / mainRect.height : DEFAULT_PTY_SIZE.rows;
	return liveColumn.map((paneId) => {
		const rect = rects.get(paneId)!;
		return { paneId, cols: Math.round(rect.width * gridCols), rows: Math.round(rect.height * gridRows), order: columnPaneIds.indexOf(paneId) };
	});
}

/**
 * A fresh detached session is 80x24 until a client attaches, too small for a column
 * layout. Grow the window to the default terminal size, and hand back the call that
 * returns it to automatic sizing. Best effort: failures are logged and the splits go on.
 */
export async function giveWindowRoom(taskId: string, socket: string): Promise<() => Promise<void>> {
	const target = taskSessionName(taskId);
	try {
		const size = await tmux.displayMessage(WINDOW_SIZE_FORMAT, { target, socket });
		if (!size || (size.width >= DEFAULT_PTY_SIZE.cols && size.height >= DEFAULT_PTY_SIZE.rows)) return async () => {};
		await tmux.resizeWindow({ target: size.windowId, cols: Math.max(size.width, DEFAULT_PTY_SIZE.cols), rows: Math.max(size.height, DEFAULT_PTY_SIZE.rows), socket });
		return async () => {
			// resize-window pinned the window to manual sizing; dropping that hands it back to the client.
			await tmux.unsetWindowOption(size.windowId, "window-size", { socket }).catch((err) =>
				log.warn("Could not restore automatic window sizing", { taskId: taskId.slice(0, 8), error: String(err) }),
			);
		};
	} catch (err) {
		log.warn("Could not give the window room for the agent columns", { taskId: taskId.slice(0, 8), error: String(err) });
		return async () => {};
	}
}
