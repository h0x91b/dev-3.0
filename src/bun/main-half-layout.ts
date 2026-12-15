/**
 * Keeps the main agent on the left half of its window and every other pane of that
 * window on the right half, on both backends (see
 * `decisions/2026/12/15/main-agent-keeps-left-half.md`). The pure planning lives in
 * `src/shared/main-half-layout.ts`.
 *
 * Panes are added through {@link withMainHalfLayout} and removed through
 * {@link reapplyMainHalfLayout}. A window the user rearranged is left alone.
 */

import type { Task } from "../shared/types";
import { mainPaneEntry, withSoleAgentAsMain } from "../shared/main-pane-entry";
import { mainHalfLayoutManaged, nativeMainHalfManaged, parseLayoutCells, planMainHalfLayout, sameSplitShape, type CellRect } from "../shared/main-half-layout";
import { buildMainHalfTree } from "../shared/split-tree-layouts";
import { createSplitTree, getPaneRects, listPaneIds, type SplitTree } from "../shared/split-tree";
import { DEFAULT_PTY_SIZE } from "../shared/terminal-size";
import * as data from "./data";
import { nativeTaskPaneLayout, nativeTaskPanesState, setNativeTaskPaneLayout } from "./native-task-panes";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { MAIN_HALF_LAYOUT_FORMAT, TMUX_MAIN_HALF_LAYOUT_OPTION, taskSessionName, tmux } from "./tmux";
import { createLogger } from "./logger";

const log = createLogger("main-half-layout");

/** The first pane of a native task's SplitTree is its agent (importing `NATIVE_AGENT_PANE_ID` pulls in pty-server). */
const NATIVE_MAIN_PANE_ID = createSplitTree().root.id;

export interface MainHalfPane {
	paneId: string;
	cols: number;
	rows: number;
}

/** What the layout knows about the task's main window before a pane is added. */
export interface MainHalfWindow {
	/** The main pane exists in a window this module can read. */
	mainAlive: boolean;
	/** The window still has the shape dev3 gave it and may be re-cut. */
	managed: boolean;
	/** Splitting this pane puts the new one last in the right half; the main pane itself when it is alone. */
	appendTarget: string | null;
	/** tmux only: the user is looking at the main window, so a split aimed at "the session" lands in it. */
	mainWindowActive: boolean;
	/** Every pane but main, in the order they fill the right half, with the cells they occupy now. */
	others: MainHalfPane[];
	/** Native only: the window in cells, read before the split changes the main pane's share. */
	nativeGrid: NativeGrid | null;
}

const UNKNOWN_WINDOW: MainHalfWindow = { mainAlive: false, managed: false, appendTarget: null, mainWindowActive: false, others: [], nativeGrid: null };

export interface MainHalfOptions {
	/** The main pane when the caller knows it better than the saved task (wake, a just-written registry). `null` = no main pane. */
	mainPaneId?: string | null;
}

/**
 * The tree dev3 last applied per native task, with the window size it was cut for: native has
 * no window option to keep it in, and a pane's reported size lags behind a layout change.
 */
const nativeApplied = new Map<string, { tree: SplitTree; grid: NativeGrid }>();

interface NativeGrid {
	cols: number;
	rows: number;
}

/** The pane set is gone: a later one starts from a clean slate. */
export function forgetMainHalfLayout(taskId: string): void {
	nativeApplied.delete(taskId);
}

const chains = new Map<string, Promise<unknown>>();

/** One pane event at a time per task: a spawn and a close must not read each other's half-done window. */
function exclusive<T>(taskId: string, fn: () => Promise<T>): Promise<T> {
	const run = (chains.get(taskId) ?? Promise.resolve()).then(fn, fn);
	const tail = run.catch(() => {});
	chains.set(taskId, tail);
	void tail.then(() => {
		if (chains.get(taskId) === tail) chains.delete(taskId);
	});
	return run;
}

async function resolveMainPaneId(task: Task, override: string | null | undefined): Promise<string | null> {
	if (override !== undefined) return override;
	if (taskTerminalBackendIdentity(task) === "native") return NATIVE_MAIN_PANE_ID;
	const project = await data.getProject(task.projectId);
	const fresh = await data.getTask(project, task.id);
	return mainPaneEntry(withSoleAgentAsMain(fresh.sessionState?.panes ?? []))?.paneId?.trim() || null;
}

interface TmuxWindow {
	windowId: string;
	windowActive: boolean;
	zoomed: boolean;
	stored: string;
	layout: string;
	/** In pane-index order, which is the order tmux hands layout cells out in. */
	paneIds: string[];
}

async function readTmuxWindow(task: Task, socket: string, mainPaneId: string): Promise<TmuxWindow | null> {
	const rows = await tmux.listPanes(MAIN_HALF_LAYOUT_FORMAT, { target: taskSessionName(task.id), scope: "session", socket });
	const main = rows.find((row) => row.paneId === mainPaneId);
	if (!main) return null;
	const panes = rows.filter((row) => row.windowId === main.windowId).sort((a, b) => a.paneIndex - b.paneIndex);
	return {
		windowId: main.windowId,
		windowActive: main.windowActive,
		zoomed: main.zoomed,
		stored: main.stored,
		layout: main.layout,
		paneIds: panes.map((row) => row.paneId),
	};
}

async function inspectTmux(task: Task, socket: string, mainPaneId: string): Promise<MainHalfWindow> {
	const window = await readTmuxWindow(task, socket, mainPaneId);
	const parsed = window ? parseLayoutCells(window.layout) : null;
	if (!window || !parsed) return UNKNOWN_WINDOW;
	const others = window.paneIds.slice(1).flatMap((paneId) => {
		const rect = parsed.panes.get(paneId);
		return rect ? [{ paneId, cols: rect.width, rows: rect.height }] : [];
	});
	// tmux hands cells out in pane-index order: main has to come first for the layout to put it on the left.
	const managed = !window.zoomed && window.paneIds[0] === mainPaneId && mainHalfLayoutManaged({ stored: window.stored, current: window.layout });
	return {
		mainAlive: true,
		managed,
		appendTarget: window.paneIds[window.paneIds.length - 1],
		mainWindowActive: window.windowActive,
		others,
		nativeGrid: null,
	};
}

/** The window in cells, scaled from the main pane's real size (the tree itself has none). */
async function nativeWindowGrid(taskId: string, tree: SplitTree): Promise<NativeGrid> {
	const main = (await nativeTaskPanesState(taskId))?.panes.find((pane) => pane.paneId === NATIVE_MAIN_PANE_ID);
	const mainRect = getPaneRects(tree).get(NATIVE_MAIN_PANE_ID);
	return {
		cols: main && mainRect && mainRect.width > 0 ? Math.round(main.cols / mainRect.width) : DEFAULT_PTY_SIZE.cols,
		rows: main && mainRect && mainRect.height > 0 ? Math.round(main.rows / mainRect.height) : DEFAULT_PTY_SIZE.rows,
	};
}

async function inspectNative(task: Task): Promise<MainHalfWindow> {
	const tree = await nativeTaskPaneLayout(task.id);
	const ids = tree ? listPaneIds(tree) : [];
	if (!tree || !ids.includes(NATIVE_MAIN_PANE_ID)) return UNKNOWN_WINDOW;
	const known = nativeApplied.get(task.id);
	// Untouched since dev3 cut it: the size it was cut for still holds, whatever the panes report by now.
	const grid = known && sameSplitShape(known.tree, tree) ? known.grid : await nativeWindowGrid(task.id, tree);
	const rects = getPaneRects(tree);
	const others = ids
		.filter((paneId) => paneId !== NATIVE_MAIN_PANE_ID)
		.map((paneId) => {
			const rect = rects.get(paneId)!;
			return { paneId, cols: Math.round(rect.width * grid.cols), rows: Math.round(rect.height * grid.rows) };
		});
	const managed = tree.zoomedPaneId === null && nativeMainHalfManaged({ stored: nativeApplied.get(task.id)?.tree, current: tree });
	return { mainAlive: true, managed, appendTarget: ids[ids.length - 1], mainWindowActive: true, others, nativeGrid: grid };
}

/** Never throws: a window that cannot be read is simply not managed. */
async function inspect(task: Task, socket: string, options: MainHalfOptions): Promise<MainHalfWindow> {
	try {
		const mainPaneId = await resolveMainPaneId(task, options.mainPaneId);
		if (!mainPaneId) return UNKNOWN_WINDOW;
		return taskTerminalBackendIdentity(task) === "native" ? await inspectNative(task) : await inspectTmux(task, socket, mainPaneId);
	} catch (err) {
		log.warn("Could not read the main window", { taskId: task.id.slice(0, 8), error: String(err) });
		return UNKNOWN_WINDOW;
	}
}

function sameCells(a: ReadonlyMap<string, CellRect>, b: ReadonlyMap<string, CellRect>): boolean {
	return a.size === b.size && [...b].every(([id, rect]) => {
		const other = a.get(id);
		return !!other && other.left === rect.left && other.top === rect.top && other.width === rect.width && other.height === rect.height;
	});
}

async function applyTmux(task: Task, socket: string, options: MainHalfOptions): Promise<void> {
	const mainPaneId = await resolveMainPaneId(task, options.mainPaneId);
	const window = mainPaneId ? await readTmuxWindow(task, socket, mainPaneId) : null;
	const parsed = window ? parseLayoutCells(window.layout) : null;
	if (!window || !parsed || window.zoomed || window.paneIds[0] !== mainPaneId) return;
	const plan = planMainHalfLayout({ width: parsed.width, height: parsed.height, paneIds: window.paneIds });
	if (!sameCells(parsed.panes, plan.rects)) await tmux.selectCustomLayout(window.windowId, plan.layout, { socket });
	if (window.stored !== plan.layout) await tmux.setWindowOption(window.windowId, TMUX_MAIN_HALF_LAYOUT_OPTION, plan.layout, { socket });
}

async function applyNative(task: Task, knownGrid: NativeGrid | null): Promise<void> {
	const tree = await nativeTaskPaneLayout(task.id);
	if (!tree || tree.zoomedPaneId !== null || !listPaneIds(tree).includes(NATIVE_MAIN_PANE_ID)) return;
	const grid = knownGrid ?? (await nativeWindowGrid(task.id, tree));
	const next = buildMainHalfTree(tree, NATIVE_MAIN_PANE_ID, grid);
	if (next !== tree) await setNativeTaskPaneLayout(task.id, next);
	nativeApplied.set(task.id, { tree: next, grid });
}

async function apply(task: Task, socket: string, options: MainHalfOptions, window: MainHalfWindow | null): Promise<void> {
	try {
		if (taskTerminalBackendIdentity(task) === "native") await applyNative(task, window?.nativeGrid ?? null);
		else await applyTmux(task, socket, options);
	} catch (err) {
		log.warn("Could not apply the main-half layout", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

/**
 * Run `op`, which opens one pane, and re-cut the window afterwards when it was still
 * the shape dev3 gave it. `op` learns beforehand whether the window is managed and where
 * to split so the new pane lands last.
 */
export function withMainHalfLayout<T extends { paneId: string }>(
	task: Task,
	socket: string,
	op: (window: MainHalfWindow) => Promise<T>,
	options: MainHalfOptions = {},
): Promise<T> {
	return exclusive(task.id, async () => {
		const before = await inspect(task, socket, options);
		const result = await op(before);
		if (before.managed && result.paneId) await apply(task, socket, options, before);
		return result;
	});
}

/** Re-cut the main window after panes left it, unless the user has rearranged it. */
export function reapplyMainHalfLayout(task: Task, socket: string, options: MainHalfOptions = {}): Promise<void> {
	return exclusive(task.id, async () => {
		const window = await inspect(task, socket, options);
		if (window.managed) await apply(task, socket, options, window);
	});
}

/**
 * The pane a new one should be split off so it lands last in the right half: `explicit`
 * when the caller named a pane, else the append target of a managed window the user is looking at.
 */
export function appendTargetFor(window: MainHalfWindow, explicit?: string): string | undefined {
	if (explicit) return explicit;
	return window.managed && window.mainWindowActive && window.appendTarget ? window.appendTarget : undefined;
}
