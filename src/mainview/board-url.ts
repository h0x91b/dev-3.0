import type { BoardRef } from "../shared/board-view-state";

/**
 * `?project=<id>&view=<view id>` opens a browser window on one board and one board view, and brings a reload
 * back to that view. The view is this window's only: the user's saved choice stays as it was until they pick a view.
 */
export const BOARD_URL_PROJECT_PARAM = "project";
export const BOARD_URL_VIEW_PARAM = "view";

export interface BoardUrlTarget {
	projectId: string | null;
	/** A registered view id, e.g. `builtin:table` or `<extension id>:<view id>`. */
	viewId: string | null;
}

export function parseBoardUrl(search: string): BoardUrlTarget {
	const params = new URLSearchParams(search);
	return {
		projectId: params.get(BOARD_URL_PROJECT_PARAM)?.trim() || null,
		viewId: params.get(BOARD_URL_VIEW_PARAM)?.trim() || null,
	};
}

let target: BoardUrlTarget | null = null;
let opened = false;
const listeners = new Set<() => void>();

function current(): BoardUrlTarget {
	target ??= parseBoardUrl(typeof window === "undefined" ? "" : window.location.search);
	return target;
}

function drop(params: readonly string[], next: BoardUrlTarget): void {
	target = next;
	const url = new URL(window.location.href);
	for (const name of params) url.searchParams.delete(name);
	window.history.replaceState(window.history.state, "", `${url.pathname}${url.search}${url.hash}`);
	for (const listener of listeners) listener();
}

/** The project this window's URL asks for, once: the caller opens it instead of the last route. */
export function takeBoardUrlProject(): string | null {
	const { projectId } = current();
	opened = projectId !== null;
	return projectId;
}

/** A reload comes back to what was on screen; only a fresh visit to the URL goes to its board. */
export function isPageReload(): boolean {
	const [navigation] = performance.getEntriesByType?.("navigation") ?? [];
	return (navigation as PerformanceNavigationTiming | undefined)?.type === "reload";
}

/** The user went somewhere else, so a reload must not pull them back to the board the URL named. */
export function leaveBoardUrl(projectOnScreen: string | null): void {
	const { projectId } = current();
	if (!opened || !projectId || projectOnScreen === projectId) return;
	opened = false;
	drop([BOARD_URL_PROJECT_PARAM, BOARD_URL_VIEW_PARAM], { projectId: null, viewId: null });
}

/** The view the URL asks this board to show, or null. A `view` with no `project` applies to whichever board opens. */
export function boardUrlView(board: BoardRef): string | null {
	const { projectId, viewId } = current();
	if (!viewId) return null;
	return projectId === null || (board.kind === "project" && board.id === projectId) ? viewId : null;
}

/** The user picked a view: from here the board follows their choice again. */
export function clearBoardUrlView(): void {
	const { projectId, viewId } = current();
	if (viewId) drop([BOARD_URL_VIEW_PARAM], { projectId, viewId: null });
}

export function subscribeBoardUrl(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function resetBoardUrlForTests(): void {
	target = null;
	opened = false;
	listeners.clear();
}
