import { useSyncExternalStore } from "react";
import { isBuiltinItem } from "../plugins/slot-registry";

/**
 * The user's arrangement of the dock's tabs, one for every task. Only `arrangeable` panels are written
 * here; every other tab follows the default side, the one the whole panel was last moved to.
 */
export type TaskDockSide = "left" | "right";
/** One column of the dock. A side's inner column, next to the chat, goes by the side's own name. */
export type DockSlot = TaskDockSide | "left-outer" | "right-outer";

export interface TaskDockLayout {
	/** Arrangeable panel ids in the user's order; one not listed stands where its `order` puts it. */
	order: readonly string[];
	/** The side of each tab moved on its own. */
	sides: Readonly<Record<string, TaskDockSide>>;
	/** Arrangeable panel ids in the outer column of their side. */
	outer: readonly string[];
	/** Panel ids hidden in every task. */
	hidden: readonly string[];
}

export const SIDES: readonly TaskDockSide[] = ["left", "right"];
/** In the order the columns stand on screen. */
export const SLOTS: readonly DockSlot[] = ["left-outer", "left", "right", "right-outer"];
const LAYOUT_KEY = "dev3-task-dock-layout";
/** The default side. */
const SIDE_KEY = "dev3-task-dock-side";
const EMPTY: TaskDockLayout = { order: [], sides: {}, outer: [], hidden: [] };

const listeners = new Set<() => void>();
/** Hidden tabs a link opened, by dock key: they show in that task until hidden again. Never stored. */
const revealed = new Map<string, Set<string>>();
let layout = readLayout();
let defaultSide = readSide();

function strings(value: unknown): string[] {
	return Array.isArray(value) ? value.filter((id): id is string => typeof id === "string") : [];
}

function parseLayout(raw: string | null): TaskDockLayout {
	try {
		const parsed = JSON.parse(raw ?? "null") as Partial<Record<keyof TaskDockLayout, unknown>> | null;
		const sides = parsed?.sides && typeof parsed.sides === "object" ? Object.entries(parsed.sides) : [];
		return {
			order: strings(parsed?.order),
			sides: Object.fromEntries(sides.filter((entry): entry is [string, TaskDockSide] => entry[1] === "left" || entry[1] === "right")),
			outer: strings(parsed?.outer),
			hidden: strings(parsed?.hidden),
		};
	} catch {
		return EMPTY;
	}
}

/** `fallback`: what this window holds, kept when storage is blocked. */
function readLayout(fallback: TaskDockLayout = EMPTY): TaskDockLayout {
	try {
		return parseLayout(localStorage.getItem(LAYOUT_KEY));
	} catch {
		return fallback;
	}
}

function readSide(): TaskDockSide {
	try {
		return localStorage.getItem(SIDE_KEY) === "left" ? "left" : "right";
	} catch {
		return "right";
	}
}

function changed(): void {
	for (const listener of listeners) listener();
}

/** Re-reads first, so this write keeps another window's choices. */
function write(change: (current: TaskDockLayout) => TaskDockLayout): void {
	layout = change(readLayout(layout));
	try {
		localStorage.setItem(LAYOUT_KEY, JSON.stringify(layout));
	} catch { /* storage full or blocked: the choice only lasts this session */ }
	changed();
}

export function subscribeTaskDockLayout(listener: () => void): () => void {
	listeners.add(listener);
	return () => {
		listeners.delete(listener);
	};
}

export function otherSide(side: TaskDockSide): TaskDockSide {
	return side === "left" ? "right" : "left";
}

export function sideOf(slot: DockSlot): TaskDockSide {
	return slot === "left" || slot === "left-outer" ? "left" : "right";
}

export function outerOf(side: TaskDockSide): DockSlot {
	return `${side}-outer`;
}

export function isOuter(slot: DockSlot): slot is `${TaskDockSide}-outer` {
	return slot !== sideOf(slot);
}

/** The same column on the other side of the chat. */
export function acrossOf(slot: DockSlot): DockSlot {
	const side = otherSide(sideOf(slot));
	return isOuter(slot) ? outerOf(side) : side;
}

export function getTaskDockSide(): TaskDockSide {
	return defaultSide;
}

export function setTaskDockSide(next: TaskDockSide): void {
	if (defaultSide === next) return;
	defaultSide = next;
	try {
		if (next === "left") localStorage.setItem(SIDE_KEY, next);
		else localStorage.removeItem(SIDE_KEY);
	} catch { /* storage blocked: the choice only lasts this session */ }
	changed();
}

export function useTaskDockSide(): TaskDockSide {
	return useSyncExternalStore(subscribeTaskDockLayout, getTaskDockSide);
}

export function taskPanelSide(panelId: string): TaskDockSide {
	return layout.sides[panelId] ?? defaultSide;
}

export function taskPanelSlot(panelId: string): DockSlot {
	const side = taskPanelSide(panelId);
	return layout.outer.includes(panelId) ? outerOf(side) : side;
}

/** Panel ids hidden in every task, in the order they were hidden. */
export function hiddenTabIds(): readonly string[] {
	return layout.hidden;
}

export function isTabShown(taskId: string, panelId: string): boolean {
	return !layout.hidden.includes(panelId) || !!revealed.get(taskId)?.has(panelId);
}

export function useTabShown(taskId: string, panelId: string): boolean {
	return useSyncExternalStore(subscribeTaskDockLayout, () => isTabShown(taskId, panelId));
}

/** Shows a hidden tab in this one task; the saved layout does not change. */
export function revealTab(taskId: string, panelId: string): void {
	if (isTabShown(taskId, panelId)) return;
	const shown = revealed.get(taskId) ?? new Set<string>();
	revealed.set(taskId, shown.add(panelId));
	changed();
}

function forgetRevealed(panelId: string): void {
	for (const shown of revealed.values()) shown.delete(panelId);
}

export function hideTab(panelId: string): void {
	forgetRevealed(panelId);
	write((current) => ({ ...current, hidden: [...current.hidden.filter((id) => id !== panelId), panelId] }));
}

export function restoreTab(panelId: string): void {
	forgetRevealed(panelId);
	write((current) => ({ ...current, hidden: current.hidden.filter((id) => id !== panelId) }));
}

export function setTaskPanelSlot(panelId: string, slot: DockSlot): void {
	write((current) => {
		const outer = current.outer.filter((id) => id !== panelId);
		return { ...current, sides: { ...current.sides, [panelId]: sideOf(slot) }, outer: isOuter(slot) ? [...outer, panelId] : outer };
	});
}

/** Puts `panelId` in the outer or inner column of its side and `others` in the opposite one, in one write. */
export function splitTabs(panelId: string, outer: boolean, others: readonly string[]): void {
	write((current) => {
		const kept = current.outer.filter((id) => id !== panelId && !others.includes(id));
		return { ...current, outer: [...kept, ...(outer ? [panelId] : others)] };
	});
}

/**
 * Moves everything in `slots`, all of one side, across. `arrangeableIds` names every arrangeable panel, hidden
 * ones too: each gets its side written before the default side flips under the unwritten ones.
 */
export function moveDockSlots(slots: readonly DockSlot[], arrangeableIds: readonly string[]): void {
	write((current) => {
		const sides = arrangeableIds.map((id) => {
			const side = current.sides[id] ?? defaultSide;
			return [id, slots.includes(current.outer.includes(id) ? outerOf(side) : side) ? otherSide(side) : side] as const;
		});
		return { ...current, sides: { ...current.sides, ...Object.fromEntries(sides) } };
	});
	if (slots.includes(defaultSide)) setTaskDockSide(otherSide(defaultSide));
}

type Ordered = { def: { id: string; order?: number; arrangeable?: boolean; foldable?: boolean } };

/** The user's order; a panel they never moved goes before the first one its `order` precedes. */
export function sortArrangeableTabs<T extends Ordered>(tabs: readonly T[]): T[] {
	const rank = new Map(layout.order.map((id, index) => [id, index]));
	const byOrder = [...tabs].sort((a, b) => (a.def.order ?? 0) - (b.def.order ?? 0));
	const sorted = byOrder.filter((tab) => rank.has(tab.def.id)).sort((a, b) => rank.get(a.def.id)! - rank.get(b.def.id)!);
	for (const tab of byOrder) {
		if (rank.has(tab.def.id)) continue;
		const at = sorted.findIndex((other) => (other.def.order ?? 0) > (tab.def.order ?? 0));
		sorted.splice(at === -1 ? sorted.length : at, 0, tab);
	}
	return sorted;
}

/** A strip's order: arrangeable tabs, then the other built-ins by `order`, then the rest as opened. */
export function orderDockTabs<T extends Ordered>(tabs: readonly T[]): T[] {
	const fixed = (tab: T) => !tab.def.arrangeable && isBuiltinItem(tab.def.id) && !tab.def.foldable;
	return [
		...sortArrangeableTabs(tabs.filter((tab) => tab.def.arrangeable)),
		...tabs.filter(fixed).sort((a, b) => (a.def.order ?? 0) - (b.def.order ?? 0)),
		...tabs.filter((tab) => !tab.def.arrangeable && !fixed(tab)),
	];
}

/** Puts `panelId` next to `targetId`. `ids` are all arrangeable panels in their current order. */
export function reorderTab(ids: readonly string[], panelId: string, targetId: string, after: boolean): void {
	const next = ids.filter((id) => id !== panelId);
	const at = next.indexOf(targetId);
	if (at === -1) return;
	next.splice(after ? at + 1 : at, 0, panelId);
	// A panel that is not registered right now keeps its entry.
	write((current) => ({ ...current, order: [...next, ...current.order.filter((id) => !ids.includes(id))] }));
}

export function resetTaskDockLayoutForTests(): void {
	revealed.clear();
	layout = readLayout();
	defaultSide = readSide();
	changed();
}
