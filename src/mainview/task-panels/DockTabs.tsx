import { useCallback, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { HarnessIcon } from "../harness/HarnessIcon";
import { useT, type TFunction } from "../i18n";
import ControlMenu from "../components/ControlMenu";
import { OverflowDotsIcon } from "../components/HeaderIcons";
import { PanelRightIcon } from "../components/TaskIcons";
import { useItemMenuGesture } from "../hooks/useItemMenuGesture";
import { paletteShortcutKeys } from "../keymap";
import { useKeymapVersion } from "../keymap-store";
import { isMac, isRemote } from "../utils/platform";
import { isBuiltinItem, type SlotEntry } from "../plugins/slot-registry";
import { isOuter, sideOf, type DockSlot } from "./dock-layout";
import { activateTaskPanel, clearTaskDockFocus, closeTaskPanel, columnOf, DOCK_REGION_ATTR, isTaskDockDrawerUnseen, peekTaskDockFocus, requestTaskDockTabFocus, setTaskDockShown, subscribeTaskDocks, tabDomId } from "./dock-store";
import type { useDockDrag } from "./dock-drag";
import { dockMenuEntries, returnMenuFocus, type DockMenuScope } from "./dock-menu";
import { TOGGLE_DOCK_SHORTCUT } from "./side-panels-shortcut";
import { panelBadgeCount, panelClosable, panelTitle, type TaskPanelBadge, type TaskPanelDef } from "./registry";

/** Where each column, or its rail, stands around the chat (CSS `order`); a resize handle takes the step toward it. */
export const COLUMN_ORDER: Readonly<Record<DockSlot, number>> = { "left-outer": -4, left: -2, right: 2, "right-outer": 4 };

/** Bible §9: the dock shows four tabs, the rest wait in "More". */
export const MAX_VISIBLE_TABS = 4;

/**
 * The tab budget, the `placeSlotItems` rule (bible §5.12), over tabs already in strip order:
 * arrangeable ones and built-ins are never folded into More (a `foldable` one counts as an
 * extension); extensions share what is left of the four, and an active one past that room
 * takes the last extension spot (or shows anyway when built-ins fill the strip).
 */
export function splitDockTabs<T extends { def: { id: string; foldable?: boolean; arrangeable?: boolean } }>(tabs: readonly T[], active: string | null): { visible: T[]; more: T[] } {
	const fixed = (tab: T) => !!tab.def.arrangeable || (isBuiltinItem(tab.def.id) && !tab.def.foldable);
	const extensions = tabs.filter((tab) => !fixed(tab));
	const room = Math.max(0, MAX_VISIBLE_TABS - (tabs.length - extensions.length));
	const shown = extensions.slice(0, room);
	const activeExtension = extensions.find((tab) => tab.def.id === active);
	if (activeExtension && !shown.includes(activeExtension)) {
		if (shown.length > 0) shown[shown.length - 1] = activeExtension;
		else shown.push(activeExtension);
	}
	return { visible: tabs.filter((tab) => fixed(tab) || shown.includes(tab)), more: extensions.filter((tab) => !shown.includes(tab)) };
}

interface OpenMenu {
	at: { top: number; left: number };
	/** The arrangeable tab the menu is for, `null` for the strip itself. */
	panelId: string | null;
	returnFocus: HTMLElement | null;
	/** Opened by the "…" button, which shows it is open. */
	byButton?: boolean;
}

export function DockTabs({ dev3, scope, hasOthers, tabPanelId, dragProps, draggedId }: {
	dev3: boolean;
	scope: DockMenuScope;
	/** Another column is drawn. */
	hasOthers: boolean;
	tabPanelId: string;
	dragProps: ReturnType<typeof useDockDrag>["strip"];
	draggedId: string | null;
}) {
	const t = useT();
	const { taskId, row: tabs, front: active, slot, slots, home } = scope;
	const left = sideOf(slot) === "left";
	const { visible, more } = splitDockTabs(tabs, active);
	usePanelStatuses(taskId, tabs.map((tab) => tab.def));
	const stripRef = useRef<HTMLDivElement>(null);
	const [menu, setMenu] = useState<OpenMenu | null>(null);
	const gesture = useItemMenuGesture((at, returnFocus, target) => {
		const panelId = target.closest("[data-dock-tab]")?.getAttribute("data-dock-tab") ?? null;
		setMenu({ at, panelId, returnFocus });
	});
	const buttonRef = useRef<HTMLButtonElement>(null);
	const frontId = tabs.some((tab) => tab.def.id === active && tab.def.arrangeable) ? active : null;
	function openFromButton() {
		const rect = buttonRef.current?.getBoundingClientRect();
		// The menu's `min-w-[10rem]` in px: its right edge meets the button's.
		setMenu({ at: { top: (rect?.bottom ?? 0) + 4, left: (rect?.right ?? 0) - 160 }, panelId: frontId, returnFocus: buttonRef.current, byButton: true });
	}
	// The "More" menu is portaled, but React still bubbles its events here: only the strip's own DOM counts.
	const own = <E extends React.SyntheticEvent>(handler: (event: E) => void) => (event: E) => {
		if (event.currentTarget.contains(event.target as Node)) handler(event);
	};
	function onKeyDown(event: React.KeyboardEvent) {
		const buttons = Array.from(stripRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
		const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
		if (current < 0) return;
		if (event.key === "Delete") {
			const tab = visible[current];
			if (tab && panelClosable(tab.def, taskId)) {
				event.preventDefault();
				closeTaskPanel(taskId, tab.def.id);
			}
			return;
		}
		if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
		event.preventDefault();
		const next = buttons[(current + (event.key === "ArrowRight" ? 1 : buttons.length - 1)) % buttons.length];
		next.focus();
		next.click();
	}
	return (
		<>
			<div
				onContextMenu={own(gesture.onContextMenu)}
				onKeyDown={own(gesture.onKeyDown)}
				onPointerDown={own((event: React.PointerEvent<HTMLElement>) => {
					gesture.onPointerDown(event);
					dragProps.onPointerDown(event);
				})}
				onPointerMove={own(gesture.onPointerMove)}
				onPointerUp={own(gesture.onPointerUp)}
				onPointerCancel={own(gesture.onPointerCancel)}
				onClickCapture={own(dragProps.onClickCapture)}
				data-testid="task-dock-strip"
				data-dock-strip={slot}
				data-dock-home={home}
				className="flex h-[37px] flex-shrink-0 select-none items-center gap-0.5 border-b border-edge px-1.5"
			>
				<div ref={stripRef} role="tablist" aria-label={t(!hasOthers ? "taskDock.tabs" : isOuter(slot) ? (left ? "taskDock.tabsLeftOuter" : "taskDock.tabsRightOuter") : left ? "taskDock.tabsLeft" : "taskDock.tabsRight")} onKeyDown={onKeyDown} className="flex min-w-0 flex-1 items-center gap-0.5">
					{visible.map((tab) => {
						const selected = tab.def.id === active;
						const title = panelTitle(tab.def, t);
						return (
							<div
								key={tab.def.id}
								role="presentation"
								data-dock-tab={tab.def.arrangeable ? tab.def.id : undefined}
								className={`flex min-w-0 items-center rounded-md transition-colors ${selected ? "bg-elevated text-fg" : "text-fg-3 hover:bg-raised-hover hover:text-fg"} ${draggedId === tab.def.id ? "opacity-30" : ""}`}
							>
								<button
									type="button"
									role="tab"
									id={tabDomId(taskId, tab.def.id)}
									aria-selected={selected}
									aria-controls={selected ? tabPanelId : undefined}
									tabIndex={selected ? 0 : -1}
									onClick={() => activateTaskPanel(taskId, tab.def.id, { remember: !tab.def.foldable })}
									className="flex min-w-0 items-center px-2.5 py-1 text-xs font-medium"
								>
									<StatusDot def={tab.def} taskId={taskId} />
									<PanelTitle def={tab.def} taskId={taskId} title={title} />
								</button>
								{panelClosable(tab.def, taskId) && (
									// Mouse affordance only: keyboard users close the focused tab with Delete.
									<button
										type="button"
										tabIndex={-1}
										data-dock-nodrag=""
										onClick={() => closeTaskPanel(taskId, tab.def.id)}
										aria-label={t("taskDock.closeTab", { title })}
										title={t("taskDock.closeTab", { title })}
										className="mr-1 flex h-4 w-4 flex-shrink-0 items-center justify-center rounded text-fg-muted hover:bg-overlay-hover hover:text-fg"
									>
										{dev3 ? <HarnessIcon name="circle-x" className="size-3.5" /> : <span aria-hidden="true" className="text-sm leading-none">×</span>}
									</button>
								)}
							</div>
						);
					})}
				</div>
				{more.length > 0 && <MoreTabs taskId={taskId} tabs={more} />}
				<button
					ref={buttonRef}
					type="button"
					onClick={() => (menu?.byButton ? setMenu(null) : openFromButton())}
					onKeyDown={(event) => {
						if (event.key !== "ArrowDown" || menu?.byButton) return;
						event.preventDefault();
						openFromButton();
					}}
					aria-label={t("taskDock.menu")}
					title={t("taskDock.menu")}
					aria-haspopup="menu"
					aria-expanded={!!menu?.byButton}
					data-testid="task-dock-menu"
					data-dock-nodrag=""
					// A variant, so it wins over the resting ink.
					className={`${PANEL_TOGGLE_BUTTON} ${STRIP_BUTTON_GAP} aria-expanded:text-accent`}
				>
					<OverflowDotsIcon className="h-3.5 w-3.5" />
				</button>
				<HideDockButton dev3={dev3} taskId={taskId} slots={slots} left={left} hasOthers={hasOthers} />
			</div>
			{menu && (
				<ControlMenu
					label={t("taskDock.menu")}
					pos={menu.at}
					entries={dockMenuEntries(t, scope, menu.panelId)}
					onClose={() => {
						setMenu(null);
						returnMenuFocus(menu.returnFocus);
					}}
				/>
			)}
		</>
	);
}

const BADGE_PILL = "flex-shrink-0 rounded-full bg-warning/20 px-1.5 text-micro font-bold leading-4 tabular-nums text-warning-strong";
const BADGE = `ml-1.5 ${BADGE_PILL}`;
const NEWS_DOT = "size-1.5 flex-shrink-0 rounded-full bg-accent";

/** A tab's title and its count (Session: what waits on the user); the count's meaning is read with the title. */
function PanelTitle({ def, taskId, title }: { def: TaskPanelDef; taskId: string; title: string }) {
	if (!def.badge) return <span className="truncate">{title}</span>;
	return <BadgedTitle def={def} taskId={taskId} title={title} />;
}

function BadgedTitle({ def, taskId, title }: { def: TaskPanelDef; taskId: string; title: string }) {
	const t = useT();
	const count = useSyncExternalStore(def.badge!.subscribe, () => panelBadgeCount(def, taskId, def.badge));
	const news = useSyncExternalStore(def.badge!.subscribe, () => panelBadgeCount(def, taskId, def.badge!.dot));
	const said = [count > 0 && badgeLabel(def.badge!, t, count), news > 0 && badgeLabel(def.badge!.dot!, t, news)].filter(Boolean).join(", ");
	return (
		<>
			<span className="truncate">
				{title}
				{said && <span className="sr-only">{`, ${said}`}</span>}
			</span>
			{count > 0 && <span aria-hidden="true" data-testid="task-dock-badge" className={BADGE}>{count}</span>}
			{news > 0 && <span aria-hidden="true" data-testid="task-dock-dot" className={`ml-1.5 ${NEWS_DOT}`} />}
		</>
	);
}

const NO_STATUS: TaskPanelDef[] = [];

/** The panels with a state to show for the task; re-renders when one of them changes. */
function usePanelStatuses(taskId: string, panels: readonly TaskPanelDef[]): TaskPanelDef[] {
	const stateful = panels.filter((def) => def.status);
	const latest = useRef(stateful);
	latest.current = stateful;
	const ids = stateful.map((def) => def.id).join("\u0000");
	const subscribe = useCallback((onChange: () => void) => {
		const offs = latest.current.map((def) => def.status!.subscribe(onChange));
		return () => offs.forEach((off) => off());
		// eslint-disable-next-line react-hooks/exhaustive-deps -- resubscribe when the panels with a state change
	}, [ids]);
	const states = useSyncExternalStore(subscribe, () => latest.current.map((def) => def.status!.get(taskId) ?? "").join(","));
	return states.replaceAll(",", "") ? stateful.filter((def) => def.status!.get(taskId)) : NO_STATUS;
}

function StatusDot({ def, taskId }: { def: TaskPanelDef; taskId: string }) {
	const t = useT();
	const status = def.status?.get(taskId);
	if (!status) return null;
	const label = def.status!.label(t, status);
	return (
		<span title={label} data-testid="task-dock-status" data-status={status} className={`mr-1.5 size-2 flex-shrink-0 rounded-full ${status === "failed" ? "bg-danger" : "bg-success"}`}>
			<span className="sr-only">{`${label} `}</span>
		</span>
	);
}

function badgeLabel(badge: Pick<TaskPanelBadge, "label">, t: TFunction, count: number): string {
	try {
		return badge.label(t, count);
	} catch {
		return String(count);
	}
}

/** For the Show rail while the dock is hidden: its panels' counts added up, and what their dots say. */
function useBadgeTotal(taskId: string, panels: readonly TaskPanelDef[]): { waiting: number; news: string } {
	const t = useT();
	const badged = useRef<TaskPanelDef[]>([]);
	badged.current = panels.filter((def) => def.badge);
	const key = badged.current.map((def) => def.id).join("\u0000");
	const subscribe = useCallback((onChange: () => void) => {
		const offs = badged.current.map((def) => def.badge!.subscribe(onChange));
		return () => offs.forEach((off) => off());
		// eslint-disable-next-line react-hooks/exhaustive-deps -- resubscribe when the badged panels change
	}, [key]);
	const waiting = useSyncExternalStore(subscribe, () => badged.current.reduce((sum, def) => sum + panelBadgeCount(def, taskId, def.badge), 0));
	const news = useSyncExternalStore(subscribe, () =>
		badged.current
			.flatMap((def) => {
				const count = panelBadgeCount(def, taskId, def.badge!.dot);
				return count > 0 ? [badgeLabel(def.badge!.dot!, t, count)] : [];
			})
			.join(", "),
	);
	return { waiting, news };
}

function useToggleKeys(): string {
	useKeymapVersion();
	return paletteShortcutKeys(TOGGLE_DOCK_SHORTCUT, isMac(), isRemote());
}

/** The Active Tasks sidebar's own toggle (`sidebar-hide`), mirrored: same 20 px box and ink, a 28 px hit area. */
const PANEL_TOGGLE_BUTTON = "task-anim relative inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-fg-muted transition-[color,background-color,scale] duration-150 ease-out after:absolute after:-inset-1 after:content-[''] hover:bg-fg/5 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.96]";

/** With the strip's `gap-0.5`, 28 px from centre to centre, so two hit areas never overlap. */
const STRIP_BUTTON_GAP = "ml-1.5";

function withKeys(label: string, keys: string): string {
	return keys ? `${label} (${keys})` : label;
}

function HideDockButton({ dev3, taskId, slots, left, hasOthers }: { dev3: boolean; taskId: string; slots: readonly DockSlot[]; left: boolean; hasOthers: boolean }) {
	const t = useT();
	const keys = useToggleKeys();
	// ⌘\ hides every column, so a button for one column does not name it.
	const label = t(hasOthers ? "taskDock.hideSide" : "taskDock.hide");
	return (
		<button type="button" onClick={() => setTaskDockShown(taskId, false, { slots, moveFocus: true })} aria-label={label} title={hasOthers ? label : withKeys(label, keys)} data-testid="task-dock-hide" data-dock-nodrag="" className={`${PANEL_TOGGLE_BUTTON} ${STRIP_BUTTON_GAP}`}>
			{dev3 ? <HarnessIcon name={left ? "panel-left-close" : "panel-right-close"} className="size-3.5" /> : <PanelRightIcon open className={`h-3.5 w-3.5 ${left ? "-scale-x-100" : ""}`} />}
		</button>
	);
}

/**
 * The one way back besides the shortcut: a thin rail of its own, so it never covers terminal cells or the
 * chat's Copy buttons and tool rows, which run to the pane's edge. It shows its column again, or, with every
 * tab hidden in all tasks (`menu`), opens the menu that brings one back.
 */
export function DockRail({ dev3, taskId, slot, slots, hasOthers, drawer, panels, menu }: {
	dev3: boolean;
	taskId: string;
	/** The column the rail stands for. */
	slot: DockSlot;
	/** The slots it shows again. */
	slots: readonly DockSlot[];
	/** Another column is drawn. */
	hasOthers: boolean;
	drawer: boolean;
	panels: readonly TaskPanelDef[];
	menu?: DockMenuScope;
}) {
	const t = useT();
	const keys = useToggleKeys();
	const left = sideOf(slot) === "left";
	const { waiting, news } = useBadgeTotal(taskId, panels);
	const stateful = usePanelStatuses(taskId, panels);
	// An agent brought a panel to the front of the closed drawer: a diamond says so, the drawer stays shut.
	const unseen = useSyncExternalStore(subscribeTaskDocks, () => drawer && !menu && isTaskDockDrawerUnseen(taskId));
	const buttonRef = useRef<HTMLButtonElement>(null);
	const [menuAt, setMenuAt] = useState<{ top: number; left: number } | null>(null);
	useLayoutEffect(() => {
		const want = peekTaskDockFocus();
		// The rail that stands in for every tab takes it from any column.
		if (want?.target !== "show" || want.taskId !== taskId || (!menu && want.slot && columnOf(taskId, want.slot) !== slot)) return;
		clearTaskDockFocus();
		buttonRef.current?.focus();
	});
	const show = t(hasOthers ? "taskDock.showSide" : "taskDock.show");
	const name = menu
		? t("taskDock.hiddenTabs")
		: [unseen ? t("taskDock.showUnseen") : show, ...stateful.map((def) => def.status!.label(t, def.status!.get(taskId)!)), waiting > 0 && t.plural("taskDock.showWaiting", waiting), news].filter(Boolean).join(", ");
	return (
		<div data-testid="task-dock-rail" className={`flex w-9 flex-shrink-0 flex-col items-center border-edge pt-1.5 ${left ? "border-r" : "border-l"}`} style={{ order: COLUMN_ORDER[slot] }}>
			<button
				ref={buttonRef}
				type="button"
				onClick={(event) => {
					if (!menu) {
						setTaskDockShown(taskId, true, { slots, moveFocus: true });
						return;
					}
					const rect = event.currentTarget.getBoundingClientRect();
					setMenuAt({ top: rect.bottom + 4, left: rect.left });
				}}
				aria-label={name}
				aria-haspopup={menu ? "menu" : undefined}
				aria-expanded={menu ? !!menuAt : drawer ? false : undefined}
				title={menu ? name : hasOthers ? show : withKeys(show, keys)}
				data-testid="task-dock-show"
				{...{ [DOCK_REGION_ATTR]: slot }}
				className={`${PANEL_TOGGLE_BUTTON} mt-1`}
			>
				{dev3 ? <HarnessIcon name={left ? "panel-left-open" : "panel-right-open"} className="size-3.5" /> : <PanelRightIcon className={`h-3.5 w-3.5 ${left ? "-scale-x-100" : ""}`} />}
				{unseen && (
					<span aria-hidden="true" data-testid="task-dock-show-unseen" className="absolute -right-0.5 -top-0.5 size-1.5 rounded-full bg-base text-accent shadow-[0_0_0_2px_rgb(var(--surface-base))]">
						<HarnessIcon name="beadDiamond" className="size-full" />
					</span>
				)}
			</button>
			{stateful.length > 0 && (
				<span aria-hidden="true" className="mt-2 flex flex-col items-center gap-2 [&>*]:mr-0">
					{stateful.map((def) => <StatusDot key={def.id} def={def} taskId={taskId} />)}
				</span>
			)}
			{waiting > 0 && <span aria-hidden="true" data-testid="task-dock-show-badge" className={`${BADGE_PILL} mt-2`}>{waiting}</span>}
			{news && <span aria-hidden="true" data-testid="task-dock-show-dot" className={`mt-2 ${NEWS_DOT}`} />}
			{menu && menuAt && (
				<ControlMenu
					label={t("taskDock.menu")}
					pos={menuAt}
					entries={dockMenuEntries(t, menu, null)}
					onClose={() => {
						setMenuAt(null);
						returnMenuFocus(buttonRef.current);
					}}
				/>
			)}
		</div>
	);
}

function MoreTabs({ taskId, tabs }: { taskId: string; tabs: readonly SlotEntry<TaskPanelDef>[] }) {
	const t = useT();
	const [at, setAt] = useState<{ top: number; left: number } | null>(null);
	const triggerRef = useRef<HTMLButtonElement>(null);
	function open() {
		const rect = triggerRef.current?.getBoundingClientRect();
		// The menu's `min-w-[10rem]` in px: its right edge meets the trigger's.
		setAt({ top: (rect?.bottom ?? 0) + 4, left: (rect?.right ?? 0) - 160 });
	}
	const entries = tabs.map((tab) => ({
		key: tab.def.id,
		label: panelTitle(tab.def, t),
		onSelect: () => {
			activateTaskPanel(taskId, tab.def.id, { remember: !tab.def.foldable });
			requestTaskDockTabFocus(taskId, tab.def.id);
		},
	}));
	return (
		<div data-dock-nodrag="" className="flex-shrink-0">
			<button
				ref={triggerRef}
				type="button"
				onClick={() => (at ? setAt(null) : open())}
				onKeyDown={(event) => {
					if (event.key === "ArrowDown" && !at) {
						event.preventDefault();
						open();
					}
				}}
				aria-label={t("slots.more")}
				title={t("slots.more")}
				aria-haspopup="menu"
				aria-expanded={!!at}
				className={`flex items-center rounded-lg border px-1.5 py-1 transition-[color,background-color,border-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] ${
					at ? "text-fg bg-elevated border-edge-active" : "text-fg-2 border-edge bg-raised/60 hover:text-fg hover:bg-elevated hover:border-edge-active"
				}`}
			>
				<HarnessIcon name="chevrons-right" className="size-4" />
			</button>
			{at && (
				<ControlMenu
					label={t("slots.more")}
					pos={at}
					entries={entries}
					onClose={() => {
						setAt(null);
						returnMenuFocus(triggerRef.current);
					}}
				/>
			)}
		</div>
	);
}
