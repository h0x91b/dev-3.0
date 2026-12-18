import { createContext, useSyncExternalStore } from "react";
import { closeTaskPanel, getTaskDock, getTaskDocks, isTaskDockAway, isTaskDockDrawer, openTaskPanel, requestTaskDockTabFocus, setTaskDockDrawerReturn, subscribeTaskDocks, taskCanDock } from "../task-panels/dock-store";
import type { ToolCardProps } from "./HarnessBlocks";

/**
 * A conversation item (a tool call, with its diff or output) opened as a dock tab of its own.
 * Each one is a task panel registered on demand and dropped when its tab closes; nothing is stored.
 */
export const ITEM_PANEL_PREFIX = "builtin:harness-item:";
/** Item tabs one task keeps; opening one more closes the oldest that is not in front. */
export const MAX_ITEM_TABS = 6;

/**
 * What an item tab shows: a tool call's props, or a subagent card's. A subagent's `id` is its item id
 * (`subagentItemId`) and `callId` the parent's tool call, which its live pushes are found by.
 */
export type HarnessItem = ToolCardProps & { kind?: "subagent"; callId?: string };

export function itemPanelId(taskId: string, itemId: string): string {
	return `${ITEM_PANEL_PREFIX}${taskId}:${itemId}`;
}

/** A subagent's item id, by its card key: never its `subagentId`, which old sessions repeat (review 2679 W1). */
export function subagentItemId(cardKey: string): string {
	return `subagent/${cardKey}`;
}

/** True inside an item tab: rows there open in place, never as more tabs. */
export const InlineToolsContext = createContext(false);

export function isItemPanelId(panelId: string): boolean {
	return panelId.startsWith(ITEM_PANEL_PREFIX);
}

const items = new Map<string, HarnessItem>();
const itemListeners = new Set<() => void>();
/** Registers the dock panel for one item; returns its removal. Set by the task-panels built-in while it runs. */
let registrar: ((panelId: string) => () => void) | null = null;
const registered = new Map<string, () => void>();
let unsubscribeDocks: (() => void) | null = null;

function subscribeItems(listener: () => void): () => void {
	itemListeners.add(listener);
	return () => {
		itemListeners.delete(listener);
	};
}

function notifyItems(): void {
	for (const listener of itemListeners) listener();
}

/** Rows hear both: a dock that comes or goes, and the built-in that owns the panels starting or stopping. */
function subscribeAvailability(listener: () => void): () => void {
	const offDocks = subscribeTaskDocks(listener);
	const offItems = subscribeItems(listener);
	return () => {
		offDocks();
		offItems();
	};
}

/** The latest state of an open item: the row re-publishes while its tab is open, so a running tool's tab follows it. */
export function publishHarnessItem(panelId: string, item: HarnessItem): void {
	if (!registered.has(panelId)) return;
	items.set(panelId, item);
	notifyItems();
}

export function getHarnessItem(panelId: string): HarnessItem | undefined {
	return items.get(panelId);
}

export function useHarnessItem(panelId: string): HarnessItem | undefined {
	return useSyncExternalStore(subscribeItems, () => items.get(panelId));
}

/** A closed tab takes its panel and its item with it. */
function prune(): void {
	const open = new Set<string>();
	for (const dock of getTaskDocks().values()) for (const id of dock.open) open.add(id);
	for (const [panelId, dispose] of registered) {
		if (open.has(panelId)) continue;
		registered.delete(panelId);
		items.delete(panelId);
		dispose();
	}
}

/** Called by the built-in that owns the panels; `null` when it goes away, which drops every item panel. */
export function setHarnessItemRegistrar(next: ((panelId: string) => () => void) | null): void {
	registrar = next;
	if (next && !unsubscribeDocks) unsubscribeDocks = subscribeTaskDocks(prune);
	if (next) {
		notifyItems();
		return;
	}
	unsubscribeDocks?.();
	unsubscribeDocks = null;
	const disposers = [...registered.values()];
	registered.clear();
	items.clear();
	for (const dispose of disposers) dispose();
	notifyItems();
}

/** Whether a row of this task opens as a tab: the task is on screen with room for a dock. Otherwise it opens inline. */
export function itemTabsAvailable(taskId: string): boolean {
	return registrar !== null && taskCanDock(taskId);
}

export function useItemTabsAvailable(taskId: string): boolean {
	return useSyncExternalStore(subscribeAvailability, () => itemTabsAvailable(taskId));
}

/** The item's tab is the one in front of a dock the user can see: its row shows as selected. */
export function useItemInFront(taskId: string, panelId: string): boolean {
	return useSyncExternalStore(subscribeTaskDocks, () => {
		const dock = getTaskDock(taskId);
		return dock.active === panelId && dock.open.includes(panelId) && !isTaskDockAway(taskId);
	});
}

export function useItemTabOpen(taskId: string, panelId: string): boolean {
	return useSyncExternalStore(subscribeTaskDocks, () => getTaskDock(taskId).open.includes(panelId));
}

/**
 * Opens the item's tab in front (the user clicked its row) and keeps the task's item tabs under the cap.
 * `from`: the row, when a keyboard opened it or the tab lands in a drawer over the chat. Focus then moves to
 * the new tab, and Escape in the drawer brings it back to the row.
 */
export function openHarnessItem(item: HarnessItem, { from, keyboard = false }: { from?: HTMLElement | null; keyboard?: boolean } = {}): boolean {
	if (!registrar || !taskCanDock(item.taskId)) return false;
	const panelId = itemPanelId(item.taskId, item.id);
	const drawer = isTaskDockDrawer(item.taskId);
	// Open first, register after: opening a drawer notifies before the tab is in the dock, and `prune` would drop it.
	openTaskPanel(item.taskId, panelId, { activate: true, reveal: true });
	items.set(panelId, item);
	if (!registered.has(panelId)) registered.set(panelId, registrar(panelId));
	const others = getTaskDock(item.taskId).open.filter((id) => isItemPanelId(id) && id !== panelId);
	for (const stale of others.slice(0, Math.max(0, others.length - (MAX_ITEM_TABS - 1)))) closeTaskPanel(item.taskId, stale);
	if (drawer || keyboard) {
		requestTaskDockTabFocus(item.taskId, panelId);
		if (drawer && from) setTaskDockDrawerReturn(item.taskId, from);
	}
	return true;
}

export function resetHarnessItemsForTests(): void {
	setHarnessItemRegistrar(null);
}
