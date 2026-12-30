import type { Task } from "../../shared/types";
import type { ControlMenuEntry } from "../components/ControlMenu";
import type { TFunction } from "../i18n";
import type { SlotEntry } from "../plugins/slot-registry";
import { hiddenTabIds, isTabShown, otherSide, reorderTab, sortArrangeableTabs, taskPanelSide, type TaskDockSide } from "./dock-layout";
import { getTaskDock, hideTaskTab, moveTaskDockPanel, moveTaskTabAcross, openTaskPanel, peekTaskDockFocus, requestTaskDockTabFocus, restoreTaskTab } from "./dock-store";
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
	side: TaskDockSide;
	/** Both sides of the chat fit, so one tab can cross it. */
	canCross: boolean;
}

export function arrangeableIds(entries: readonly SlotEntry<TaskPanelDef>[]): string[] {
	return sortArrangeableTabs(entries.filter((entry) => entry.def.arrangeable)).map((entry) => entry.def.id);
}

/** The hidden tabs this task can bring back. */
export function restorableTabs(taskId: string, task: Task | undefined, entries: readonly SlotEntry<TaskPanelDef>[]): SlotEntry<TaskPanelDef>[] {
	return hiddenTabIds().flatMap((id) => (isTabShown(taskId, id) ? [] : entries.filter((entry) => entry.def.id === id && panelOpenable(entry.def, task, taskId))));
}

/** The menu's rows for a tab, or for the blank part of the strip (`panelId` null), in groups split by a line. */
export function dockMenuEntries(t: TFunction, { taskId, task, entries, row, front, side, canCross }: DockMenuScope, panelId: string | null): ControlMenuEntry[] {
	const rowIds = row.map((entry) => entry.def.id);

	const own: ControlMenuEntry[] = [];
	const tab = panelId ? row.find((entry) => entry.def.id === panelId && entry.def.arrangeable) : undefined;
	if (panelId && tab) {
		const stands = taskPanelSide(panelId);
		// Only tabs of one side trade places, also in a panel that holds both.
		const peers = rowIds.filter((id, index) => row[index].def.arrangeable && taskPanelSide(id) === stands);
		const at = peers.indexOf(panelId);
		const shift = (key: string, label: string, neighbour: string | undefined, after: boolean): ControlMenuEntry => ({
			key,
			label,
			disabled: !neighbour,
			onSelect: () => {
				if (!neighbour) return;
				reorderTab(arrangeableIds(entries), panelId, neighbour, after);
				requestTaskDockTabFocus(taskId, panelId);
			},
		});
		if (peers.length > 1) own.push(shift("earlier", t("taskDock.tabEarlier"), peers[at - 1], false), shift("later", t("taskDock.tabLater"), peers[at + 1], true));
		if (canCross) {
			const to = otherSide(stands);
			own.push({ key: "across", label: t(to === "left" ? "taskDock.tabToLeft" : "taskDock.tabToRight"), onSelect: () => moveTaskTabAcross(taskId, panelId, to, rowIds) });
		}
		own.push({ key: "hide", label: t("taskDock.tabHide"), onSelect: () => hideTaskTab(taskId, panelId, rowIds) });
		const title = panelTitle(tab.def, t);
		for (const entry of own) entry.section = title;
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
		whole.push({
			key: "panel",
			label: t(side === "left" ? "taskDock.moveRight" : "taskDock.moveLeft"),
			onSelect: () => {
				const focus = panelId ?? front;
				moveTaskDockPanel(taskId, side, arrangeableIds(entries));
				if (focus) requestTaskDockTabFocus(taskId, focus);
			},
		});
	}

	return [own, tabs, whole]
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
