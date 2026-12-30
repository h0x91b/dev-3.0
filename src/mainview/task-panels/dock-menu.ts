import type { Task } from "../../shared/types";
import type { ControlMenuEntry } from "../components/ControlMenu";
import type { TFunction } from "../i18n";
import type { SlotEntry } from "../plugins/slot-registry";
import { hiddenTabIds, isTabShown, reorderTab, sideOf, SLOTS, sortArrangeableTabs, taskPanelSlot, type DockSlot } from "./dock-layout";
import { getTaskDock, hideTaskTab, moveTaskDockPanel, moveTaskTab, openTaskPanel, peekTaskDockFocus, requestTaskDockTabFocus, restoreTaskTab, splitTaskTab } from "./dock-store";
import { panelOpenable, panelTitle, type TaskPanelDef } from "./registry";

/** What the menu of one dock column, or of the rail that stands in for every tab, acts on. */
export interface DockMenuScope {
	taskId: string;
	task: Task | undefined;
	/** Every registered panel. */
	entries: readonly SlotEntry<TaskPanelDef>[];
	/** The column's tabs in strip order; empty on the rail. */
	row: readonly SlotEntry<TaskPanelDef>[];
	/** The row's front tab. */
	front: string | null;
	/** The column. */
	slot: DockSlot;
	/** The slots drawn in it. */
	slots: readonly DockSlot[];
	/** The slot a tab dropped on it gets. */
	home: DockSlot;
	/** The slot a tab moved across the chat takes; null when two sides do not fit. */
	across: DockSlot | null;
	/** A tab can take a column of its own on this side; "narrow": only the room for it is missing. */
	canSplit: "yes" | "narrow" | null;
	/** The `home` of the other column on this side, when it is drawn. */
	neighbour: DockSlot | null;
}

export function arrangeableIds(entries: readonly SlotEntry<TaskPanelDef>[]): string[] {
	return sortArrangeableTabs(entries.filter((entry) => entry.def.arrangeable)).map((entry) => entry.def.id);
}

/** A column's movable tabs, in strip order: what a split shares out. */
export function movableRow(row: readonly SlotEntry<TaskPanelDef>[]): string[] {
	return row.filter((entry) => entry.def.arrangeable).map((entry) => entry.def.id);
}

/** Moves a column's tabs to the other side of the chat; one holding both sides moves those of its own. */
export function moveDockColumn({ taskId, slot, slots, entries }: DockMenuScope): void {
	moveTaskDockPanel(taskId, slots.filter((each) => sideOf(each) === sideOf(slot)), arrangeableIds(entries));
}

/** The hidden tabs this task can bring back. */
export function restorableTabs(taskId: string, task: Task | undefined, entries: readonly SlotEntry<TaskPanelDef>[]): SlotEntry<TaskPanelDef>[] {
	return hiddenTabIds().flatMap((id) => (isTabShown(taskId, id) ? [] : entries.filter((entry) => entry.def.id === id && panelOpenable(entry.def, task, taskId))));
}

/** The menu's rows for a tab, or for the blank part of the strip (`panelId` null), in groups split by a line. */
export function dockMenuEntries(t: TFunction, scope: DockMenuScope, panelId: string | null): ControlMenuEntry[] {
	const { taskId, task, entries, row, front, slot, across, canSplit, neighbour } = scope;
	const rowIds = row.map((entry) => entry.def.id);

	// The tab's own rows: its place in the row, its column and side, then Hide.
	const shifts: ControlMenuEntry[] = [];
	const places: ControlMenuEntry[] = [];
	const hides: ControlMenuEntry[] = [];
	const tab = panelId ? row.find((entry) => entry.def.id === panelId && entry.def.arrangeable) : undefined;
	if (panelId && tab) {
		const stands = taskPanelSlot(panelId);
		// Only tabs of one slot trade places, also in a column that holds several.
		const peers = rowIds.filter((id, index) => row[index].def.arrangeable && taskPanelSlot(id) === stands);
		const at = peers.indexOf(panelId);
		const shift = (key: string, label: string, peer: string | undefined, after: boolean): ControlMenuEntry => ({
			key,
			label,
			disabled: !peer,
			onSelect: () => {
				if (!peer) return;
				reorderTab(arrangeableIds(entries), panelId, peer, after);
				requestTaskDockTabFocus(taskId, panelId);
			},
		});
		if (peers.length > 1) shifts.push(shift("left", t("taskDock.tabLeft"), peers[at - 1], false), shift("right", t("taskDock.tabRight"), peers[at + 1], true));
		if (canSplit === "yes") places.push({ key: "split", label: t(sideOf(slot) === "left" ? "taskDock.splitLeft" : "taskDock.splitRight"), onSelect: () => splitTaskTab(taskId, panelId, true, movableRow(row)) });
		else if (canSplit === "narrow") places.push({ key: "split", label: t("taskDock.splitNarrow"), disabled: true });
		// Named by where the other column stands on screen.
		if (neighbour) places.push({ key: "merge", label: t(SLOTS.indexOf(neighbour) < SLOTS.indexOf(slot) ? "taskDock.mergeLeft" : "taskDock.mergeRight"), onSelect: () => moveTaskTab(taskId, panelId, neighbour, rowIds) });
		if (across) places.push({ key: "across", label: t(sideOf(across) === "left" ? "taskDock.dockLeft" : "taskDock.dockRight"), onSelect: () => moveTaskTab(taskId, panelId, across, rowIds) });
		if (tab.def.hideable !== false) hides.push({ key: "hide", label: t("taskDock.tabHide"), onSelect: () => hideTaskTab(taskId, panelId, rowIds) });
		const title = panelTitle(tab.def, t);
		for (const entry of [...shifts, ...places, ...hides]) entry.section = title;
	}

	const hidden = hiddenTabIds();
	const open = getTaskDock(taskId).open;
	const tabs: ControlMenuEntry[] = entries
		.filter((entry) => !open.includes(entry.def.id) && !hidden.includes(entry.def.id) && panelOpenable(entry.def, task, taskId))
		.map((entry) => ({
			key: `open:${entry.def.id}`,
			label: t("taskDock.openTab", { title: panelTitle(entry.def, t) }),
			onSelect: () => {
				openTaskPanel(taskId, entry.def.id, { reveal: true, remember: !entry.def.foldable });
				requestTaskDockTabFocus(taskId, entry.def.id);
			},
		}));
	const section = t("taskDock.hiddenTabs");
	tabs.push(...restorableTabs(taskId, task, entries).map((entry) => ({ key: `restore:${entry.def.id}`, label: panelTitle(entry.def, t), section, onSelect: () => restoreTaskTab(taskId, entry.def.id) })));

	const whole: ControlMenuEntry[] = [];
	if (row.length > 0) {
		// Named by where it goes: the other side of this column.
		whole.push({
			key: "panel",
			label: t(sideOf(slot) === "left" ? "taskDock.dockAllRight" : "taskDock.dockAllLeft"),
			onSelect: () => {
				const focus = panelId ?? front;
				moveDockColumn(scope);
				if (focus) requestTaskDockTabFocus(taskId, focus);
			},
		});
	}

	return [shifts, places, hides, tabs, whole]
		.filter((group) => group.length > 0)
		.flatMap((group, index) => group.map((entry, at) => ({ ...entry, separated: index > 0 && at === 0 })));
}

/**
 * A closed dock menu gives the focus back to `element`, unless the pick asked for a tab or the rail:
 * returning first would close a drawer the tab is in.
 */
export function returnMenuFocus(element: HTMLElement | null): void {
	if (!peekTaskDockFocus()) element?.focus();
}
