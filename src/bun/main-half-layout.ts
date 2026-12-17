/**
 * Keeps the main agent on the left half of its window and every other pane on the right half, on both
 * backends: decisions/2026/12/15/main-agent-keeps-left-half.md. A window the user rearranged is left alone.
 */

import type { Task } from "../shared/types";
import { mainPaneEntry, withSoleAgentAsMain } from "../shared/main-pane-entry";
import { MAIN_HALF_MANUAL, MAIN_HALF_PENDING, mainHalfLayoutManaged, nativeMainHalfManaged, parseLayoutCells, planMainHalfLayout, sameSplitShape, type CellRect } from "../shared/main-half-layout";
import { buildMainHalfTree } from "../shared/split-tree-layouts";
import { NATIVE_FIRST_PANE_ID, getPaneRects, listPaneIds, windowCellsFromPane } from "../shared/split-tree";
import { DEFAULT_PTY_SIZE } from "../shared/terminal-size";
import * as data from "./data";
import { nativeTaskPaneLayout, nativeTaskPaneWindow, setNativeMainHalf, setNativeTaskPaneLayout } from "./native-task-panes";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { MAIN_HALF_LAYOUT_FORMAT, TMUX_MAIN_HALF_LAYOUT_OPTION, taskSessionName, tmux } from "./tmux";
import { createLogger } from "./logger";

const log = createLogger("main-half-layout");

export interface MainHalfPane {
	paneId: string;
	cols: number;
	rows: number;
}

/** What the layout knows about the task's main window before a pane is added. */
export interface MainHalfWindow {
	/** The main pane exists in a window this module can read. */
	mainAlive: boolean;
	/** The window still has the shape dev3 gave it and may be re-cut now. */
	managed: boolean;
	/** The same, but the window is zoomed: the next pane waits as pending until it can be re-cut. */
	deferred: boolean;
	/** Splitting this pane puts the new one last in the right half; the main pane itself when it is alone. */
	appendTarget: string | null;
	/** tmux only: the user is looking at the main window, so a split aimed at "the session" lands in it. */
	mainWindowActive: boolean;
	/** Every pane of the window, main first, in pane-index order. */
	paneIds: string[];
	/** Every pane but main, in the order they fill the right half, with the cells they occupy now. */
	others: MainHalfPane[];
	/** The window in cells; native reads it before a split changes the main pane's share. */
	size: CellSize | null;
	/** Native only: the grid `size` was read as, and the main pane's reported size at that moment. */
	native: { grid: CellSize; reported: CellSize | null } | null;
}

const UNKNOWN_WINDOW: MainHalfWindow = { mainAlive: false, managed: false, deferred: false, appendTarget: null, mainWindowActive: false, paneIds: [], others: [], size: null, native: null };

export interface MainHalfOptions {
	/** The main pane when the caller knows it better than the saved task (wake, a just-written registry). `null` = no main pane. */
	mainPaneId?: string | null;
}

interface CellSize {
	cols: number;
	rows: number;
}

const chains = new Map<string, Promise<unknown>>();

/** One pane event at a time per task: a spawn and a close must not read each other's half-done window. */
function exclusive<T>(taskId: string, run: () => Promise<T>): Promise<T> {
	const queued = (chains.get(taskId) ?? Promise.resolve()).then(run, run);
	const tail = queued.catch(() => {});
	chains.set(taskId, tail);
	void tail.then(() => {
		if (chains.get(taskId) === tail) chains.delete(taskId);
	});
	return queued;
}

async function resolveMainPaneId(task: Task, override: string | null | undefined): Promise<string | null> {
	if (override !== undefined) return override;
	if (taskTerminalBackendIdentity(task) === "native") return NATIVE_FIRST_PANE_ID;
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
	const others = window.paneIds.filter((paneId) => paneId !== mainPaneId).flatMap((paneId) => {
		const rect = parsed.panes.get(paneId);
		return rect ? [{ paneId, cols: rect.width, rows: rect.height }] : [];
	});
	// tmux hands cells out in pane-index order: main has to come first for the layout to put it on the left.
	const shape = window.paneIds[0] === mainPaneId && mainHalfLayoutManaged({ stored: window.stored, current: window.layout });
	if (!shape && window.stored !== MAIN_HALF_MANUAL) {
		await tmux.setWindowOption(window.windowId, TMUX_MAIN_HALF_LAYOUT_OPTION, MAIN_HALF_MANUAL, { socket }).catch((err) =>
			log.warn("Could not remember that the window is manual", { taskId: task.id.slice(0, 8), error: String(err) }),
		);
	}
	return {
		mainAlive: true,
		managed: shape && !window.zoomed,
		deferred: shape && window.zoomed,
		appendTarget: window.paneIds[window.paneIds.length - 1],
		mainWindowActive: window.windowActive,
		paneIds: window.paneIds,
		others,
		size: { cols: parsed.width, rows: parsed.height },
		native: null,
	};
}

async function inspectNative(task: Task): Promise<MainHalfWindow> {
	const stored = await nativeTaskPaneWindow(task.id);
	const tree = stored?.tree;
	const ids = tree ? listPaneIds(tree) : [];
	if (!tree || !ids.includes(NATIVE_FIRST_PANE_ID)) return UNKNOWN_WINDOW;
	const mainPane = stored.panes.find((pane) => pane.paneId === NATIVE_FIRST_PANE_ID);
	const reported = mainPane ? { cols: mainPane.cols, rows: mainPane.rows } : null;
	const rects = getPaneRects(tree);
	let baseline = stored.mainHalf;
	// A lone main drops the manual and pending markers; a remembered cut keeps its grid for a quick reopen.
	if (ids.length <= 1 && typeof baseline === "string") {
		await setNativeMainHalf(task.id, undefined).catch((err) => log.warn("Could not clear the main-half marker", { taskId: task.id.slice(0, 8), error: String(err) }));
		baseline = undefined;
	}
	const applied = typeof baseline === "object" ? baseline : undefined;
	// The main pane still reports the size the window was cut for: that cut size holds (a pane reports a resize late).
	const cutSizeHolds = !!applied && (!reported || (applied.reported?.cols === reported.cols && applied.reported?.rows === reported.rows));
	// A zoomed main pane fills the window, so its reported size is the window and not its share of the tree.
	const share = tree.zoomedPaneId === NATIVE_FIRST_PANE_ID ? WHOLE_WINDOW : rects.get(NATIVE_FIRST_PANE_ID)!;
	const measured = mainPane ? windowCellsFromPane(mainPane, share) : DEFAULT_PTY_SIZE;
	const grid = cutSizeHolds ? applied!.grid : { cols: Math.round(measured.cols), rows: Math.round(measured.rows) };
	const others = ids
		.filter((paneId) => paneId !== NATIVE_FIRST_PANE_ID)
		.map((paneId) => {
			const rect = rects.get(paneId)!;
			return { paneId, cols: Math.round(rect.width * grid.cols), rows: Math.round(rect.height * grid.rows) };
		});
	const shape = nativeMainHalfManaged({ stored: typeof baseline === "object" ? baseline.tree : baseline, current: tree });
	if (!shape && baseline !== MAIN_HALF_MANUAL) {
		await setNativeMainHalf(task.id, MAIN_HALF_MANUAL).catch((err) => log.warn("Could not remember that the window is manual", { taskId: task.id.slice(0, 8), error: String(err) }));
	}
	const zoomed = tree.zoomedPaneId !== null;
	return { mainAlive: true, managed: shape && !zoomed, deferred: shape && zoomed, appendTarget: ids[ids.length - 1], mainWindowActive: true, paneIds: ids, others, size: grid, native: { grid, reported } };
}

const WHOLE_WINDOW = { x: 0, y: 0, width: 1, height: 1 };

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

async function markPending(socket: string, window: TmuxWindow): Promise<void> {
	if (window.stored !== MAIN_HALF_MANUAL && window.stored !== MAIN_HALF_PENDING) {
		await tmux.setWindowOption(window.windowId, TMUX_MAIN_HALF_LAYOUT_OPTION, MAIN_HALF_PENDING, { socket });
	}
}

/** `added` is the pane that was just opened: a pane that landed in another window leaves this one alone. */
async function applyTmux(task: Task, socket: string, options: MainHalfOptions, added: string | undefined): Promise<void> {
	const mainPaneId = await resolveMainPaneId(task, options.mainPaneId);
	const window = mainPaneId ? await readTmuxWindow(task, socket, mainPaneId) : null;
	const parsed = window ? parseLayoutCells(window.layout) : null;
	if (!window || !parsed || window.paneIds[0] !== mainPaneId || (added && !window.paneIds.includes(added))) return;
	const plan = window.zoomed ? null : planMainHalfLayout({ width: parsed.width, height: parsed.height, paneIds: window.paneIds });
	if (!plan) return markPending(socket, window);
	if (!sameCells(parsed.panes, plan.rects)) await tmux.selectLayout(window.windowId, plan.layout, { socket });
	if (window.stored !== plan.layout) await tmux.setWindowOption(window.windowId, TMUX_MAIN_HALF_LAYOUT_OPTION, plan.layout, { socket });
}

async function applyNative(task: Task, native: NonNullable<MainHalfWindow["native"]>): Promise<void> {
	const stored = await nativeTaskPaneWindow(task.id);
	const tree = stored?.tree;
	if (!tree || !listPaneIds(tree).includes(NATIVE_FIRST_PANE_ID)) return;
	const next = tree.zoomedPaneId === null ? buildMainHalfTree(tree, NATIVE_FIRST_PANE_ID, native.grid) : null;
	if (!next) {
		if (stored.mainHalf !== MAIN_HALF_MANUAL) await setNativeMainHalf(task.id, MAIN_HALF_PENDING);
		return;
	}
	const baseline = { tree: next, ...native };
	if (sameSplitShape(next, tree)) await setNativeMainHalf(task.id, baseline);
	else await setNativeTaskPaneLayout(task.id, next, { mainHalf: baseline });
}

async function apply(task: Task, socket: string, options: MainHalfOptions, window: MainHalfWindow, added?: string): Promise<void> {
	try {
		if (window.native) await applyNative(task, window.native);
		else await applyTmux(task, socket, options, added);
	} catch (err) {
		log.warn("Could not apply the main-half layout", { taskId: task.id.slice(0, 8), error: String(err) });
	}
}

/** Runs `operation`, which opens one pane, then re-cuts the window if it still had dev3's shape. It learns where to split. */
export function withMainHalfLayout<T extends { paneId: string }>(
	task: Task,
	socket: string,
	operation: (window: MainHalfWindow) => Promise<T>,
	options: MainHalfOptions = {},
): Promise<T> {
	return exclusive(task.id, async () => {
		const before = await inspect(task, socket, options);
		const result = await operation(before);
		if ((before.managed || before.deferred) && result.paneId) await apply(task, socket, options, before, result.paneId);
		return result;
	});
}

/**
 * Re-cut the main window after panes left it, unless the user has rearranged it. `leave` is the
 * close itself: it runs inside the task's queue so a split never reads the window between the two.
 */
export function reapplyMainHalfLayout<T = void>(task: Task, socket: string, leave?: () => Promise<T>, options: MainHalfOptions = {}): Promise<T | undefined> {
	return exclusive(task.id, async () => {
		try {
			return await leave?.();
		} finally {
			const window = await inspect(task, socket, options);
			if (window.managed || window.deferred) await apply(task, socket, options, window);
		}
	});
}

/**
 * The user changed the layout through dev3's own controls (split, resize, preset, swap): the main
 * window is theirs now, so a later close does not re-cut it. Never throws; other windows are left alone.
 */
export function markMainHalfManual(task: Task, socket: string): Promise<void> {
	return exclusive(task.id, async () => {
		try {
			if (taskTerminalBackendIdentity(task) === "native") {
				const tree = await nativeTaskPaneLayout(task.id);
				if (tree && listPaneIds(tree).includes(NATIVE_FIRST_PANE_ID)) await setNativeMainHalf(task.id, MAIN_HALF_MANUAL);
				return;
			}
			const mainPaneId = await resolveMainPaneId(task, undefined);
			const window = mainPaneId ? await readTmuxWindow(task, socket, mainPaneId) : null;
			if (window?.windowActive && window.stored !== MAIN_HALF_MANUAL) {
				await tmux.setWindowOption(window.windowId, TMUX_MAIN_HALF_LAYOUT_OPTION, MAIN_HALF_MANUAL, { socket });
			}
		} catch (err) {
			log.warn("Could not mark the main window as the user's own", { taskId: task.id.slice(0, 8), error: String(err) });
		}
	});
}

/** The window id of the task's main pane (tmux), or null when it cannot be read. */
export async function mainWindowId(task: Task, socket: string): Promise<string | null> {
	try {
		const mainPaneId = await resolveMainPaneId(task, undefined);
		return mainPaneId ? ((await readTmuxWindow(task, socket, mainPaneId))?.windowId ?? null) : null;
	} catch {
		return null;
	}
}

/** What the layout knows about the main window now, read inside the task's queue. */
export function readMainHalfWindow(task: Task, socket: string): Promise<MainHalfWindow> {
	return exclusive(task.id, () => inspect(task, socket, {}));
}

/** Where to split so a new pane lands last in the right half of a managed window the user is looking at. */
export function appendTargetFor(window: MainHalfWindow): string | undefined {
	return window.managed && window.mainWindowActive && window.appendTarget ? window.appendTarget : undefined;
}
