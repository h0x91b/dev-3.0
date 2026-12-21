/**
 * Keeps the main agent on the left half of its window and every other pane on the right half, on both
 * backends: decisions/2026/12/15/main-agent-keeps-left-half.md. A window the user rearranged is left alone.
 */

import type { Task } from "../shared/types";
import { mainPaneEntry, withSoleAgentAsMain } from "../shared/main-pane-entry";
import { MAIN_HALF_MANUAL, MAIN_HALF_PENDING, chooseCycleArrangement, isNativeMainHalfApplied, mainHalfLayoutManaged, nativeMainHalfManaged, parseLayoutCells, parseMainHalfArrangement, planMainHalfLayout, sameSplitShape, type CellRect, type MainHalfArrangement, type NativeMainHalfBaseline } from "../shared/main-half-layout";
import { buildMainHalfTree } from "../shared/split-tree-layouts";
import { NATIVE_FIRST_PANE_ID, getPaneRects, listPaneIds, windowCellsFromPane, type SplitTree } from "../shared/split-tree";
import { DEFAULT_PTY_SIZE } from "../shared/terminal-size";
import * as data from "./data";
import { nativeTaskPaneWindow, publishNativeTaskPaneLayout, setNativeMainHalf, storedNativeTaskPaneLayout } from "./native-task-panes";
import { taskTerminalBackendIdentity } from "./task-terminal-backend";
import { MAIN_HALF_LAYOUT_FORMAT, TMUX_MAIN_HALF_ARRANGEMENT_OPTION, TMUX_MAIN_HALF_LAYOUT_OPTION, taskSessionName, tmux } from "./tmux";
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
	/** The arrangement of the right half dev3 remembers for the window; `rows` when it remembers none. */
	arrangement: MainHalfArrangement;
	/** Native only: the grid `size` was read as, and the main pane's reported size at that moment. */
	native: { grid: CellSize; reported: CellSize | null } | null;
}

const UNKNOWN_WINDOW: MainHalfWindow = { mainAlive: false, managed: false, deferred: false, appendTarget: null, mainWindowActive: false, paneIds: [], others: [], size: null, arrangement: "rows", native: null };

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
	arrangement: MainHalfArrangement;
	layout: string;
	activePaneId: string | null;
	/** In pane-index order, which is the order tmux hands layout cells out in. */
	paneIds: string[];
}

/** The one place a tmux window becomes manual: its remembered arrangement goes with it. */
async function markTmuxManual(windowId: string, socket: string): Promise<void> {
	// Arrangement first: a failure between the two writes never leaves manual with a stale arrangement.
	await tmux.unsetWindowOption(windowId, TMUX_MAIN_HALF_ARRANGEMENT_OPTION, { socket });
	await tmux.setWindowOption(windowId, TMUX_MAIN_HALF_LAYOUT_OPTION, MAIN_HALF_MANUAL, { socket });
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
		arrangement: parseMainHalfArrangement(main.arrangement),
		layout: main.layout,
		activePaneId: panes.find((row) => row.paneActive)?.paneId ?? null,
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
		await markTmuxManual(window.windowId, socket).catch((err) =>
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
		arrangement: window.arrangement,
		native: null,
	};
}

interface NativeRead {
	window: MainHalfWindow;
	tree: SplitTree;
	baseline: NativeMainHalfBaseline | undefined;
	/** The window is a lone main with a marker left over: it starts over, and the marker is to be cleared. */
	clearMarker: boolean;
}

/** Reads the native main window and writes nothing, as `readTmuxWindow` does for tmux. */
async function readNativeWindow(task: Task): Promise<NativeRead | null> {
	const stored = await nativeTaskPaneWindow(task.id);
	const tree = stored?.tree;
	const ids = tree ? listPaneIds(tree) : [];
	if (!tree || !ids.includes(NATIVE_FIRST_PANE_ID)) return null;
	const mainPane = stored.panes.find((pane) => pane.paneId === NATIVE_FIRST_PANE_ID);
	const reported = mainPane && mainPane.cols > 0 && mainPane.rows > 0 ? { cols: mainPane.cols, rows: mainPane.rows } : null;
	const rects = getPaneRects(tree);
	// A lone main drops the manual and pending markers; a remembered cut keeps its grid for a quick reopen.
	const clearMarker = ids.length <= 1 && !!stored.mainHalf && !isNativeMainHalfApplied(stored.mainHalf);
	const baseline = clearMarker ? undefined : stored.mainHalf;
	const applied = isNativeMainHalfApplied(baseline) ? baseline : undefined;
	// The main pane still reports the size the window was cut for: that cut size holds (a pane reports a resize late).
	const cutSizeHolds = !!applied && (!reported || (applied.reported?.cols === reported.cols && applied.reported?.rows === reported.rows));
	// A zoomed main pane fills the window, so its reported size is the window and not its share of the tree.
	const share = tree.zoomedPaneId === NATIVE_FIRST_PANE_ID ? WHOLE_WINDOW : rects.get(NATIVE_FIRST_PANE_ID)!;
	const measured = reported ? windowCellsFromPane(reported, share) : DEFAULT_PTY_SIZE;
	const grid = cutSizeHolds ? applied!.grid : { cols: Math.round(measured.cols), rows: Math.round(measured.rows) };
	const others = ids
		.filter((paneId) => paneId !== NATIVE_FIRST_PANE_ID)
		.map((paneId) => {
			const rect = rects.get(paneId)!;
			return { paneId, cols: Math.round(rect.width * grid.cols), rows: Math.round(rect.height * grid.rows) };
		});
	const marker = baseline === MAIN_HALF_MANUAL ? baseline : baseline && !applied ? MAIN_HALF_PENDING : undefined;
	const shape = nativeMainHalfManaged({ stored: applied?.tree ?? marker, current: tree });
	const zoomed = tree.zoomedPaneId !== null;
	const window: MainHalfWindow = {
		mainAlive: true,
		managed: shape && !zoomed,
		deferred: shape && zoomed,
		appendTarget: ids[ids.length - 1],
		mainWindowActive: true,
		paneIds: ids,
		others,
		size: grid,
		arrangement: parseMainHalfArrangement(baseline === MAIN_HALF_MANUAL ? undefined : baseline?.arrangement),
		native: { grid, reported },
	};
	return { window, tree, baseline, clearMarker };
}

async function inspectNative(task: Task): Promise<MainHalfWindow> {
	const read = await readNativeWindow(task);
	if (!read) return UNKNOWN_WINDOW;
	const { window, baseline } = read;
	if (read.clearMarker) {
		await setNativeMainHalf(task.id, undefined).catch((err) => log.warn("Could not clear the main-half marker", { taskId: task.id.slice(0, 8), error: String(err) }));
	}
	if (!window.managed && !window.deferred && baseline !== MAIN_HALF_MANUAL) {
		await setNativeMainHalf(task.id, MAIN_HALF_MANUAL).catch((err) => log.warn("Could not remember that the window is manual", { taskId: task.id.slice(0, 8), error: String(err) }));
	}
	return window;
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
	const plan = window.zoomed ? null : planMainHalfLayout({ width: parsed.width, height: parsed.height, paneIds: window.paneIds, arrangement: window.arrangement });
	if (!plan) return markPending(socket, window);
	if (!sameCells(parsed.panes, plan.rects)) await tmux.selectLayout(window.windowId, plan.layout, { socket });
	if (window.stored !== plan.layout) await tmux.setWindowOption(window.windowId, TMUX_MAIN_HALF_LAYOUT_OPTION, plan.layout, { socket });
}

async function applyNative(task: Task, window: MainHalfWindow): Promise<void> {
	const stored = await storedNativeTaskPaneLayout(task.id);
	const tree = stored?.tree;
	if (!tree || !window.native || stored.mainHalf === MAIN_HALF_MANUAL || !listPaneIds(tree).includes(NATIVE_FIRST_PANE_ID)) return;
	const next = tree.zoomedPaneId === null ? buildMainHalfTree(tree, NATIVE_FIRST_PANE_ID, window.native.grid, window.arrangement) : null;
	if (!next) return setNativeMainHalf(task.id, { pending: true, arrangement: window.arrangement });
	const baseline = { tree: next, ...window.native, arrangement: window.arrangement };
	if (sameSplitShape(next, tree)) await setNativeMainHalf(task.id, baseline);
	else await publishNativeTaskPaneLayout(task.id, next, { mainHalf: baseline });
}

async function apply(task: Task, socket: string, options: MainHalfOptions, window: MainHalfWindow, added?: string): Promise<void> {
	try {
		if (window.native) await applyNative(task, window);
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
 * The user changed the tmux layout through dev3's own controls (split, resize, preset, swap): the main
 * window is theirs now, so a later close does not re-cut it. Never throws; other windows are left alone.
 */
export function markTmuxMainHalfManual(task: Task, socket: string): Promise<void> {
	return exclusive(task.id, async () => {
		try {
			const mainPaneId = await resolveMainPaneId(task, undefined);
			const window = mainPaneId ? await readTmuxWindow(task, socket, mainPaneId) : null;
			if (window?.windowActive && window.stored !== MAIN_HALF_MANUAL) {
				await markTmuxManual(window.windowId, socket);
			}
		} catch (err) {
			log.warn("Could not mark the main window as the user's own", { taskId: task.id.slice(0, 8), error: String(err) });
		}
	});
}

export type MainHalfCycleResult = "applied" | "unchanged" | "fallback";

/**
 * The Layout button on the main window: restore main-half when the window left it, otherwise step the
 * right half to the next arrangement. `fallback` means this module did not lay the window out
 * (no main pane in view, too small): the caller runs the plain preset cycle and marks the window manual.
 */
export function cycleMainHalfLayout(task: Task, socket: string): Promise<MainHalfCycleResult> {
	return exclusive(task.id, async () => {
		try {
			return taskTerminalBackendIdentity(task) === "native" ? await cycleNative(task) : await cycleTmux(task, socket);
		} catch (err) {
			log.warn("Could not cycle the main-half layout", { taskId: task.id.slice(0, 8), error: String(err) });
			return "fallback";
		}
	});
}

async function cycleTmux(task: Task, socket: string): Promise<MainHalfCycleResult> {
	const mainPaneId = await resolveMainPaneId(task, undefined);
	const window = mainPaneId ? await readTmuxWindow(task, socket, mainPaneId) : null;
	const parsed = window ? parseLayoutCells(window.layout) : null;
	if (!mainPaneId || !window || !parsed || !window.windowActive) return "fallback";
	const first = window.paneIds[0];
	// tmux hands cells out in pane-index order, so main trades places with whoever is first.
	const order = window.paneIds.map((id) => (id === mainPaneId ? first : id === first ? mainPaneId : id));
	const planFor = (kind: MainHalfArrangement) => planMainHalfLayout({ width: parsed.width, height: parsed.height, paneIds: order, arrangement: kind });
	const choice = chooseCycleArrangement({
		cols: parsed.width,
		rows: parsed.height,
		others: window.paneIds.length - 1,
		separator: 1,
		window: first !== mainPaneId || !mainHalfLayoutManaged({ stored: window.stored, current: window.layout }) ? "outside" : window.stored === MAIN_HALF_PENDING ? "pending" : "managed",
		remembered: window.arrangement,
		onScreen: (kind) => {
			const plan = planFor(kind);
			return !!plan && sameCells(parsed.panes, plan.rects);
		},
	});
	if (choice === "tooSmall") return "fallback";
	// A zoomed window shows its unzoomed layout, so a click on it still has the zoom to undo.
	const arrangement = choice === "unchanged" ? (window.zoomed ? window.arrangement : null) : choice;
	if (!arrangement) return "unchanged";
	const plan = planFor(arrangement);
	if (!plan) return "fallback";
	// A swap hands focus held by the other pane to main; the focused pane must stay focused.
	const refocus = first !== mainPaneId && window.activePaneId && window.activePaneId !== mainPaneId ? window.activePaneId : null;
	try {
		if (window.zoomed) await tmux.toggleZoom(window.windowId, { socket });
		if (first !== mainPaneId) await tmux.swapPanes(mainPaneId, first, { socket });
		await tmux.selectLayout(window.windowId, plan.layout, { socket });
		await tmux.setWindowOption(window.windowId, TMUX_MAIN_HALF_LAYOUT_OPTION, plan.layout, { socket });
		await tmux.setWindowOption(window.windowId, TMUX_MAIN_HALF_ARRANGEMENT_OPTION, arrangement, { socket });
	} finally {
		if (refocus) await tmux.selectPane(refocus, { socket }).catch(() => undefined);
	}
	return "applied";
}

async function cycleNative(task: Task): Promise<MainHalfCycleResult> {
	const read = await readNativeWindow(task);
	const native = read?.window.native;
	if (!read || !native) return "fallback";
	const { window, tree, baseline } = read;
	const { grid } = native;
	const unzoomed = { ...tree, zoomedPaneId: null };
	const cut = (kind: MainHalfArrangement) => buildMainHalfTree(unzoomed, NATIVE_FIRST_PANE_ID, grid, kind);
	const choice = chooseCycleArrangement({
		cols: grid.cols,
		rows: grid.rows,
		others: window.others.length,
		separator: 0,
		window: !window.managed && !window.deferred ? "outside" : typeof baseline === "object" && "pending" in baseline ? "pending" : "managed",
		remembered: window.arrangement,
		onScreen: (kind) => {
			const next = cut(kind);
			return !!next && sameSplitShape(next, tree);
		},
	});
	if (choice === "tooSmall") return "fallback";
	// A zoomed tree keeps its shape, so a click on it still has the zoom to undo.
	const arrangement = choice === "unchanged" ? (tree.zoomedPaneId !== null ? window.arrangement : null) : choice;
	if (!arrangement) return "unchanged";
	const next = cut(arrangement);
	if (!next) return "fallback";
	// One write for the cut and its baseline; the click is the user's, so it replaces a manual marker.
	await publishNativeTaskPaneLayout(task.id, next, { mainHalf: { tree: next, ...native, arrangement }, replaceManual: true });
	return "applied";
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
