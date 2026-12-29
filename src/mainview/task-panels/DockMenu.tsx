import { useCallback, useEffect, useRef, type KeyboardEvent as ReactKeyboardEvent } from "react";
import { createPortal } from "react-dom";
import type { Task } from "../../shared/types";
import type { TFunction } from "../i18n";
import { registerBackLayer } from "../back-navigation";
import { useViewportClamp } from "../hooks/useViewportClamp";
import type { SlotEntry } from "../plugins/slot-registry";
import { useOverlayLayer } from "../utils/useOverlayLayer";
import { hiddenTabIds, isTabShown, otherSide, sortArrangeableTabs, taskPanelSide, type TaskDockSide } from "./dock-layout";
import { getTaskDock, hideTaskTab, moveTaskDockPanel, moveTaskTabAcross, openTaskPanel, requestTaskDockTabFocus, restoreTaskTab } from "./dock-store";
import { panelOpenable, panelTitle, type TaskPanelDef } from "./registry";

export type DockMenuRow =
	| { key: string; label: string; onSelect: () => void }
	| { key: string; heading: string };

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
	/** The whole panel can move: it is not one panel holding the tabs of both sides. */
	canMoveSide: boolean;
}

export function arrangeableIds(entries: readonly SlotEntry<TaskPanelDef>[]): string[] {
	return sortArrangeableTabs(entries.filter((entry) => entry.def.arrangeable)).map((entry) => entry.def.id);
}

/** The menu's groups for a tab, or for the blank part of the strip (`panelId` null). Empty groups are left out. */
export function dockMenuGroups(t: TFunction, { taskId, task, entries, row, front, side, canCross, canMoveSide }: DockMenuScope, panelId: string | null): DockMenuRow[][] {
	const rowIds = row.map((entry) => entry.def.id);

	const own: DockMenuRow[] = [];
	if (panelId && row.some((entry) => entry.def.id === panelId && entry.def.arrangeable)) {
		if (canCross) {
			const to = otherSide(taskPanelSide(panelId));
			own.push({ key: "across", label: t(to === "left" ? "taskDock.tabToLeft" : "taskDock.tabToRight"), onSelect: () => moveTaskTabAcross(taskId, panelId, to, rowIds) });
		}
		own.push({ key: "hide", label: t("taskDock.tabHide"), onSelect: () => hideTaskTab(taskId, panelId, rowIds) });
	}

	const openable = entries.filter((entry) => panelOpenable(entry.def, task, taskId));
	const hidden = hiddenTabIds();
	const open = getTaskDock(taskId).open;
	const tabs: DockMenuRow[] = openable
		.filter((entry) => !open.includes(entry.def.id) && !hidden.includes(entry.def.id))
		.map((entry) => ({
			key: `open:${entry.def.id}`,
			label: t("taskDock.openTab", { title: panelTitle(entry.def, t) }),
			onSelect: () => {
				openTaskPanel(taskId, entry.def.id, { reveal: true, remember: !entry.def.foldable });
				requestTaskDockTabFocus(taskId, entry.def.id);
			},
		}));
	const restorable = hidden.flatMap((id) => (isTabShown(taskId, id) ? [] : openable.filter((entry) => entry.def.id === id)));
	if (restorable.length > 0) {
		tabs.push(
			{ key: "hidden", heading: t("taskDock.hiddenTabs") },
			...restorable.map((entry) => ({ key: `restore:${entry.def.id}`, label: panelTitle(entry.def, t), onSelect: () => restoreTaskTab(taskId, entry.def.id) })),
		);
	}

	const whole: DockMenuRow[] = [];
	if (canMoveSide && row.length > 0) {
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

	return [own, tabs, whole].filter((group) => group.length > 0);
}

function menuRows(menu: HTMLElement | null): HTMLElement[] {
	return Array.from(menu?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
}

/**
 * The dock's menu, portaled because the column clips its overflow. Focus starts on the first row;
 * arrows, Home and End move; Escape, Tab and a pick close it and give the focus back to `returnFocus`.
 */
export function DockMenu({ at, groups, returnFocus, onClose }: {
	at: { top: number; left: number };
	groups: readonly (readonly DockMenuRow[])[];
	returnFocus: HTMLElement | null;
	onClose: () => void;
}) {
	const menuRef = useRef<HTMLDivElement>(null);
	const { position, visible } = useViewportClamp(menuRef, at);
	const close = useCallback(() => {
		const hadFocus = !!menuRef.current?.contains(document.activeElement);
		onClose();
		if (hadFocus) returnFocus?.focus();
	}, [onClose, returnFocus]);
	useOverlayLayer(menuRef, { onDismiss: close });
	const closeRef = useRef(close);
	closeRef.current = close;
	useEffect(() => registerBackLayer(() => closeRef.current()), []);
	// Not before the clamp shows the menu: focus() on a `visibility: hidden` element is a no-op.
	useEffect(() => {
		if (visible) menuRows(menuRef.current)[0]?.focus();
	}, [visible]);

	function onKeyDown(event: ReactKeyboardEvent) {
		if (event.key === "Tab") {
			event.preventDefault();
			close();
			return;
		}
		const items = menuRows(menuRef.current);
		if (items.length === 0) return;
		const current = items.indexOf(document.activeElement as HTMLElement);
		let next: number | null = null;
		if (event.key === "ArrowDown") next = (current + 1) % items.length;
		else if (event.key === "ArrowUp") next = current <= 0 ? items.length - 1 : current - 1;
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = items.length - 1;
		if (next === null) return;
		event.preventDefault();
		items[next].focus();
	}

	return createPortal(
		<>
			<div
				className="fixed inset-0 z-[10000]"
				onClick={close}
				onContextMenu={(event) => {
					event.preventDefault();
					event.stopPropagation();
					close();
				}}
			/>
			<div
				ref={menuRef}
				role="menu"
				data-testid="task-dock-menu"
				onKeyDown={onKeyDown}
				onContextMenu={(event) => {
					event.preventDefault();
					event.stopPropagation();
				}}
				className="fixed z-[10001] min-w-44 max-w-[18rem] max-h-[70vh] overflow-y-auto rounded-xl border border-edge glass-float py-1 shadow-2xl"
				style={{ top: position.top, left: position.left, visibility: visible ? "visible" : "hidden" }}
			>
				{groups.map((group, index) => (
					<div key={group[0].key} role="none">
						{index > 0 && <div role="separator" className="my-1 border-t border-edge" />}
						{group.map((row) => "heading" in row ? (
							<div key={row.key} role="presentation" className="px-3 pb-1 pt-1.5 text-xs text-fg-muted">{row.heading}</div>
						) : (
							<button
								key={row.key}
								type="button"
								role="menuitem"
								onClick={() => {
									row.onSelect();
									close();
								}}
								className="block w-full truncate px-3 py-1.5 text-left text-sm text-fg-2 hover:bg-overlay-hover hover:text-fg focus-visible:bg-overlay-hover focus-visible:text-fg focus-visible:outline-none [@media(pointer:coarse)]:min-h-[44px]"
							>
								{row.label}
							</button>
						))}
					</div>
				))}
			</div>
		</>,
		document.body,
	);
}
