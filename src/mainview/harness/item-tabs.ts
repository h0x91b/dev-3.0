import { createContext, useSyncExternalStore } from "react";
import { taskPanelSide } from "../task-panels/dock-layout";
import { closeTaskPanel, getTaskDock, getTaskDocks, isFrontTab, isTaskDockAway, isTaskDockDrawer, openTaskPanel, replaceTaskPanel, requestTaskDockTabFocus, setTaskDockDrawerReturn, subscribeTaskDocks, taskCanDock } from "../task-panels/dock-store";
import type { SubagentCardProps } from "./SubagentCard";

/**
 * A conversation item (a tool call, with its diff or output) opened as a dock tab of its own.
 * Each one is a task panel registered on demand and dropped when its tab closes; nothing is stored.
 */
export const ITEM_PANEL_PREFIX = "builtin:harness-item:";
/** Item tabs one task keeps; opening one more closes the oldest that is not in front. */
export const MAX_ITEM_TABS = 6;

/**
 * What an item tab shows: a tool call's props or a subagent card's. `id` is the item
 * id (scoped, see `ItemScopeContext`); a subagent's `callId` is the parent's tool call.
 */
export type HarnessItem = SubagentCardProps & {
	kind?: "subagent";
	callId?: string;
};

export function itemPanelId(taskId: string, itemId: string): string {
	return `${ITEM_PANEL_PREFIX}${taskId}:${itemId}`;
}

/**
 * The message a row belongs to: `m:<entry id>` once stored, `run:<run id>` while the turn streams. A call id
 * alone is not unique (a provider may repeat one across turns), so every item id starts with it.
 */
export const ItemScopeContext = createContext<string | null>(null);

export const storedItemScope = (messageId: string): string => `m:${messageId}`;
/** The stored message an item scope names; empty for a live turn's. */
export const messageIdOf = (scope: string | null | undefined): string => (scope?.startsWith("m:") ? scope.slice(2) : "");
export const liveItemScope = (runId: string): string => `run:${runId}`;

export function scopedItemId(scope: string | null, key: string): string {
	return scope ? `${scope}/${key}` : key;
}

/** A subagent card's item id, from its scoped card key. */
export function subagentItemId(scopedKey: string): string {
	return `subagent/${scopedKey}`;
}

/** The item id of a subagent that outlives its launch: one tab, whether opened while it works or from its result. */
export function childItemId(subagentId: string): string {
	return `subagent/child:${subagentId}`;
}

const LIVE_ITEM = /^(subagent\/)?run:([^/]+)\/(.+)$/;

/** Where a run's call is stored: the message id, or undefined while that run has not stored it. */
export type StoredMessageOf = (runId: string, callId: string) => string | undefined;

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
/** Live tabs settled as "No result": their run ended without storing the call, so no later row is theirs. */
const settled = new Set<string>();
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
		settled.delete(panelId);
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
	settled.clear();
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

/** The panel is the front tab of its side, and that side is on screen for the user. */
function inSight(taskId: string, panelId: string): boolean {
	return isFrontTab(taskId, panelId) && !isTaskDockAway(taskId, taskPanelSide(panelId));
}

/** The item's tab is the one in front of a dock the user can see: its row shows as selected. */
export function useItemInFront(taskId: string, panelId: string): boolean {
	return useSyncExternalStore(subscribeTaskDocks, () => inSight(taskId, panelId));
}

/** The item tab in front of a dock the user can see, or null when another tab is, or the dock is away. */
export function useFrontItem(taskId: string): string | null {
	return useSyncExternalStore(subscribeTaskDocks, () => {
		const newest = getTaskDock(taskId).recent.find(isItemPanelId);
		return newest && inSight(taskId, newest) ? newest : null;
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
	openTaskPanel(item.taskId, panelId, { activate: true, reveal: true, remember: false });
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

/** A live turn's item id as its run's stored message now holding the call names it; null when it is not live or not stored yet. */
export function storedItemIdOf(itemId: string, storedMessageOf: StoredMessageOf): string | null {
	const match = LIVE_ITEM.exec(itemId);
	const messageId = match && storedMessageOf(match[2], match[3]);
	return match && messageId ? `${match[1] ?? ""}${scopedItemId(storedItemScope(messageId), match[3])}` : null;
}

/**
 * Once pi stores the streaming message, its rows render from the transcript under the stored scope. An open tab
 * of the live turn moves there in place, to the newest stored message holding its call, and keeps following it.
 */
export function carryLiveItemTabs(taskId: string, storedMessageOf: StoredMessageOf): void {
	if (!registrar) return;
	const prefix = itemPanelId(taskId, "");
	for (const panelId of getTaskDock(taskId).open) {
		const itemId = panelId.startsWith(prefix) && !settled.has(panelId) ? storedItemIdOf(panelId.slice(prefix.length), storedMessageOf) : null;
		const item = items.get(panelId);
		if (!itemId || !item) continue;
		const to = itemPanelId(taskId, itemId);
		if (getTaskDock(taskId).open.includes(to)) {
			closeTaskPanel(taskId, panelId);
			continue;
		}
		// Registered before the swap: the dock's change prunes every item panel that is not open.
		items.set(to, { ...item, id: itemId });
		registered.set(to, registrar(to));
		replaceTaskPanel(taskId, panelId, to);
	}
}

/**
 * After a transcript read, a tab of a run that no longer runs and whose call was never stored (the run failed or
 * stopped first) has no row left to update it: it stops showing Running and says there is no result.
 */
export function settleLiveItemTabs(taskId: string, runningRunId: string | null): void {
	const prefix = itemPanelId(taskId, "");
	let changed = false;
	for (const panelId of getTaskDock(taskId).open) {
		const item = items.get(panelId);
		const run = panelId.startsWith(prefix) ? LIVE_ITEM.exec(panelId.slice(prefix.length))?.[2] : undefined;
		if (!item || item.state !== "running" || !run || run === runningRunId) continue;
		items.set(panelId, { ...item, state: "unfinished" });
		settled.add(panelId);
		changed = true;
	}
	if (changed) notifyItems();
}

export function resetHarnessItemsForTests(): void {
	setHarnessItemRegistrar(null);
}
