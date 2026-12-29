import { useSyncExternalStore } from "react";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import type { TaskDockSide } from "./dock-layout";

export const MIN_WIDTH = 360;
/** A terminal task's dock until the user sizes it. */
const DEFAULT_WIDTH = 560;
/** A dev3 task's dock until the user sizes it: compact on every monitor, the chat takes the rest. */
export const DEV3_AUTO_WIDTH = 400;
/** What the chat and the resize handles keep, whatever widths were saved. */
export const DEV3_CHAT_MIN = 560;
/** A dev3 pane narrower than this shows its dock as a drawer over the chat. */
export const DEV3_DRAWER_BELOW = 1180;
/** So does a wider pane when a pinned Explorer leaves less than this: a minimal dock beside a minimal chat. */
export const DEV3_DRAWER_BELOW_FREE = MIN_WIDTH + DEV3_CHAT_MIN;
const HANDLE_WIDTH = 7;
/** Below this free width two sides do not fit: one panel holds every tab. */
export const SPLIT_MIN_WIDTH = 2 * MIN_WIDTH + DEV3_CHAT_MIN + 2 * HANDLE_WIDTH;
const MAX_RATIO = 0.8;

/** The widest a dock may be in a pane `total` px wide; a dev3 dock also leaves the chat `DEV3_CHAT_MIN`. */
export function maxDockWidth(total: number, dev3: boolean): number {
	const share = total * MAX_RATIO;
	return Math.max(MIN_WIDTH, dev3 ? Math.min(share, total - DEV3_CHAT_MIN) : share);
}

/**
 * The width a dev3 dock shows: the user's choice, or the auto width when there is none, fitted to the pane at
 * render time. The choice itself is kept, so a narrow window never overwrites it and a wide one restores it.
 */
export function dev3DockWidth(chosen: number | null, total: number): number {
	return Math.min(maxDockWidth(total, true), Math.max(MIN_WIDTH, chosen ?? DEV3_AUTO_WIDTH));
}

/** One side's width: `dev3DockWidth` for a dev3 task, else the same fit from the terminal's standard width. */
export function fitDockWidth(chosen: number | null, total: number, dev3: boolean): number {
	return dev3 ? dev3DockWidth(chosen, total) : Math.min(maxDockWidth(total, false), Math.max(MIN_WIDTH, chosen ?? DEFAULT_WIDTH));
}

/** What both sides may take together in `free` px. */
export function dockPairRoom(free: number): number {
	return free - DEV3_CHAT_MIN - 2 * HANDLE_WIDTH;
}

/** Shrinks two sides into `room`, each by its share of what it has above the minimum. */
export function fitDockPair(left: number, right: number, room: number): [number, number] {
	const excess = left + right - room;
	const spare = left + right - 2 * MIN_WIDTH;
	if (excess <= 0 || spare <= 0) return [left, right];
	const cut = Math.min(1, excess / spare);
	return [Math.floor(left - (left - MIN_WIDTH) * cut), Math.floor(right - (right - MIN_WIDTH) * cut)];
}

/** The widths the user gave a task's dock, per side, shared by the task's chats. Newest task last. */
type TaskWidths = Partial<Record<TaskDockSide, number>>;

const WIDTHS_KEY = "dev3-task-dock-widths";
const MAX_TASKS = 200;

const listeners = new Set<() => void>();
/** This window's resizes, which hold when storage is blocked. */
const resized = new Map<string, TaskWidths>();

function readAll(): Record<string, TaskWidths> {
	try {
		const parsed: unknown = JSON.parse(localStorage.getItem(WIDTHS_KEY) ?? "{}");
		return parsed && typeof parsed === "object" ? (parsed as Record<string, TaskWidths>) : {};
	} catch {
		return {};
	}
}

export function getTaskDockWidth(taskId: string, side: TaskDockSide): number | null {
	const owner = harnessOwnerTaskId(taskId);
	const width = (resized.get(owner) ?? readAll()[owner])?.[side];
	return typeof width === "number" && Number.isFinite(width) && width > 0 ? width : null;
}

/** Only a resize by the user calls this; `null` gives the side its standard width back. */
export function setTaskDockWidth(taskId: string, side: TaskDockSide, width: number | null): void {
	const owner = harnessOwnerTaskId(taskId);
	const all = readAll();
	const next: TaskWidths = { ...(resized.get(owner) ?? all[owner]) };
	if (width === null) delete next[side];
	else next[side] = Math.round(width);
	resized.set(owner, next);
	delete all[owner];
	if (Object.keys(next).length > 0) all[owner] = next;
	for (const stale of Object.keys(all).slice(0, -MAX_TASKS)) delete all[stale];
	try {
		localStorage.setItem(WIDTHS_KEY, JSON.stringify(all));
	} catch { /* storage full or blocked: the choice only lasts this session */ }
	for (const listener of listeners) listener();
}

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function useTaskDockWidth(taskId: string, side: TaskDockSide): number | null {
	return useSyncExternalStore(subscribe, () => getTaskDockWidth(taskId, side));
}

export function resetTaskDockWidthsForTests(): void {
	resized.clear();
}
