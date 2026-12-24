// The task terminal's line-length limit: the preference and the width math.
// The limit narrows the terminal's box, so the PTY really gets fewer columns.

import { useEffect, useSyncExternalStore } from "react";
import type { SplitNode } from "../shared/split-tree";
import { getCachedGlobalSettings, patchGlobalSettings } from "./global-settings-cache";

export const TERMINAL_LINE_LIMIT = 130;
const SHEET_BORDER_PX = 1;

/** What sits between the sheet and a terminal canvas: native tiles add a percent gap and a border. */
export interface TerminalAreaChrome {
	gap: number;
	paneBorder: number;
}

export const NO_CHROME: TerminalAreaChrome = { gap: 0, paneBorder: 0 };

/** Sheet width in px, right border included, that gives a canvas exactly the limit. */
export function limitedSheetWidth(cellWidth: number, chrome: TerminalAreaChrome): number {
	let canvas = Math.ceil(TERMINAL_LINE_LIMIT * cellWidth);
	if (Math.floor(canvas / cellWidth) < TERMINAL_LINE_LIMIT) canvas += 1;
	// One spare pixel under a percent gap: the browser snaps a tile's width to whole pixels.
	const area = Math.ceil((canvas + chrome.paneBorder) / (1 - chrome.gap)) + (chrome.gap > 0 ? 1 : 0);
	return area + SHEET_BORDER_PX;
}

export function terminalWidthState({ fullWidth, sideBySide, foreignGrid, cellWidth, areaWidth, chrome }: {
	fullWidth: boolean;
	sideBySide: boolean;
	/** This viewer renders another viewer's grid, which must never be clipped. */
	foreignGrid: boolean;
	cellWidth: number | null;
	areaWidth: number | null;
	chrome: TerminalAreaChrome;
}): { toggleable: boolean; sheetWidth: number | null } {
	if (sideBySide || foreignGrid || cellWidth === null || areaWidth === null) return { toggleable: false, sheetWidth: null };
	// Rounded like the clientWidth the fit measures.
	const fullColumns = Math.floor(Math.round(areaWidth * (1 - chrome.gap) - chrome.paneBorder) / cellWidth);
	if (fullColumns <= TERMINAL_LINE_LIMIT) return { toggleable: false, sheetWidth: null };
	return { toggleable: true, sheetWidth: fullWidth ? null : limitedSheetWidth(cellWidth, chrome) };
}

/** True when a native split tree has a left-right split, zoomed or not. */
export function hasSideBySideSplit(node: SplitNode): boolean {
	if (node.type === "pane") return false;
	return node.orientation === "horizontal" || hasSideBySideSplit(node.first) || hasSideBySideSplit(node.second);
}

// Both memories spare a reopened terminal a second resize before its first reading lands. The
// side-by-side one is also live: whoever reads the tmux windows tells the terminal through it.
const sideBySideByTask = new Map<string, boolean>();
const sideBySideListeners = new Set<() => void>();

function subscribeSideBySide(listener: () => void): () => void {
	sideBySideListeners.add(listener);
	return () => sideBySideListeners.delete(listener);
}

export function lastKnownSideBySide(taskId: string): boolean {
	return sideBySideByTask.get(taskId) ?? false;
}

export function rememberSideBySide(taskId: string, sideBySide: boolean): void {
	if (sideBySide === lastKnownSideBySide(taskId)) return;
	sideBySideByTask.set(taskId, sideBySide);
	for (const listener of sideBySideListeners) listener();
}

export function useKnownSideBySide(taskId: string): boolean {
	return useSyncExternalStore(subscribeSideBySide, () => lastKnownSideBySide(taskId));
}

/** For whoever polls the task's tmux windows; an empty list says nothing about the layout. */
export function useRememberTmuxSideBySide(taskId: string, windows: readonly { sideBySide: boolean }[]): void {
	// All windows share one tmux size, so the answer must not change with the active tab.
	const sideBySide = windows.length > 0 ? windows.some((w) => w.sideBySide) : undefined;
	useEffect(() => {
		if (sideBySide !== undefined) rememberSideBySide(taskId, sideBySide);
	}, [taskId, sideBySide]);
}

let cellWidthMemory: number | null = null;

export function lastCellWidth(): number | null {
	return cellWidthMemory;
}

export function rememberCellWidth(width: number): void {
	cellWidthMemory = width;
}

let fullWidthPreference = false;
const listeners = new Set<() => void>();

function subscribe(listener: () => void): () => void {
	listeners.add(listener);
	return () => listeners.delete(listener);
}

export function setTerminalFullWidth(next: boolean): void {
	if (next === fullWidthPreference) return;
	fullWidthPreference = next;
	for (const listener of listeners) listener();
}

export function useTerminalFullWidth(): boolean {
	return useSyncExternalStore(subscribe, () => fullWidthPreference);
}

/** The tab-row button's write: applies at once, rolls back when the save fails. */
export async function saveTerminalFullWidth(next: boolean): Promise<void> {
	setTerminalFullWidth(next);
	const saved = await patchGlobalSettings({ terminalFullWidth: next ? true : undefined });
	// The failed patch has already put the cache back.
	if (!saved) setTerminalFullWidth(getCachedGlobalSettings()?.terminalFullWidth === true);
}

/** @internal Tests only. */
export function _resetTerminalWidthForTests(): void {
	sideBySideByTask.clear();
	cellWidthMemory = null;
	setTerminalFullWidth(false);
}
