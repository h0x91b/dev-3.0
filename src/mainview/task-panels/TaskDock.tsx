import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { useT, type TFunction } from "../i18n";
import type { Task } from "../../shared/types";
import { useOverlayLayer } from "../utils/useOverlayLayer";
import { OverflowDotsIcon } from "../components/HeaderIcons";
import { paletteShortcutKeys } from "../keymap";
import { useKeymapVersion } from "../keymap-store";
import { isMac, isRemote } from "../utils/platform";
import { isBuiltinItem, type SlotEntry } from "../plugins/slot-registry";
import { activateTaskPanel, clearTaskDockFocus, closeTaskPanel, DOCK_BODY_ATTR, DOCK_REGION_ATTR, dockedPanelIds, isTaskDockDrawerOpen, isTaskDockDrawerUnseen, openTaskPanel, peekTaskDockFocus, requestTaskDockTabFocus, resolveActiveTab, setTaskDockDrawerOpen, setTaskDockSeat, setTaskDockShown, subscribeTaskDocks, tabDomId, takeTaskDockDrawerReturn, useTaskDock, useTaskDockHidden } from "./dock-store";
import { TOGGLE_DOCK_SHORTCUT } from "./side-panels-shortcut";
import { getTaskPanelsRegistry, panelBadgeCount, panelOpenable, panelTitle, type TaskPanelDef } from "./registry";

const DEFAULT_WIDTH = 560;
const MIN_WIDTH = 360;
/** A dev3 task's dock starts at this share of the pane, never under 420 px, until the user drags it. */
const DEV3_DEFAULT_RATIO = 0.42;
const DEV3_MIN_DEFAULT = 420;
/** Past this the chat stops growing and the dock takes the rest (2K screens). */
const DEV3_CHAT_CAP = 1000;
/** A dev3 pane narrower than this shows its dock as a drawer over the chat. */
export const DEV3_DRAWER_BELOW = 1180;
/** A pinned panel's column, and the dock width from which it gets one (its column plus room for the tab in front). */
const PINNED_WIDTH = 380;
export const PIN_FROM_WIDTH = 900;
const MAX_RATIO = 0.8;
/** Predates the dock (it was the artifact panel's), kept so nobody's width resets. */
const WIDTH_KEY = "dev3-artifact-panel-width";
/** A dev3 task's own width, written only when the user sizes the dock: until then it follows the pane at 42 %. */
const DEV3_WIDTH_KEY = "dev3-conversation-dock-width";
/** Bible §9: the dock shows four tabs, the rest wait in "More". */
export const MAX_VISIBLE_TABS = 4;

interface ResizeSession {
	pointerId: number;
	startX: number;
	startWidth: number;
	lastWidth: number;
	target: HTMLDivElement;
	/** The pointer moved: a plain click on the handle is not the user choosing a width. */
	moved: boolean;
	previousCursor: string;
	previousUserSelect: string;
	rafId: number | null;
}

function storedWidth(key: string): number | null {
	try {
		const value = Number(localStorage.getItem(key));
		if (Number.isFinite(value) && value >= MIN_WIDTH) return value;
	} catch { /* ignore */ }
	return null;
}

/**
 * Tab order and budget, the `placeSlotItems` rule (bible §5.12): built-ins first by
 * their `order`, then extensions in opening order. Built-ins are never folded into More
 * (a `foldable` one counts as an extension); extensions share what is left of the four,
 * and an active one past that room takes the last extension spot (or shows anyway when
 * built-ins fill the strip).
 */
export function splitDockTabs<T extends { def: { id: string; order?: number; foldable?: boolean } }>(tabs: readonly T[], active: string | null): { visible: T[]; more: T[] } {
	const fixed = (tab: T) => isBuiltinItem(tab.def.id) && !tab.def.foldable;
	const builtins = tabs.filter(fixed).sort((a, b) => (a.def.order ?? 0) - (b.def.order ?? 0));
	const extensions = tabs.filter((tab) => !fixed(tab));
	const room = Math.max(0, MAX_VISIBLE_TABS - builtins.length);
	const shown = extensions.slice(0, room);
	const activeExtension = extensions.find((tab) => tab.def.id === active);
	if (activeExtension && !shown.includes(activeExtension)) {
		if (shown.length > 0) shown[shown.length - 1] = activeExtension;
		else shown.push(activeExtension);
	}
	return { visible: [...builtins, ...shown], more: extensions.filter((tab) => !shown.includes(tab)) };
}

interface TaskDockProps {
	taskId: string;
	/** The inline diff covers the workspace: no seat at all, open panels wait offscreen. */
	covered: boolean;
	/** Room for a side panel (not narrow, not immersive). Without it the task sits with no dock. */
	canDock: boolean;
	/** The task's record, for the panels "+" may open; a dev3 task also gets the wider default. */
	task?: Task;
	dev3?: boolean;
	/** The workspace pane's width, 0 before it is measured. A dev3 dock turns into a drawer below 1180 px. */
	paneWidth?: number;
}

/** A dev3 dock's width until the user drags it: 42 % (420 px at least), and once the chat reaches its cap, the rest. */
function dev3AutoWidth(total: number): number {
	return Math.max(DEV3_MIN_DEFAULT, total * DEV3_DEFAULT_RATIO, total - DEV3_CHAT_CAP);
}

/**
 * The task workspace's right-hand dock: a drag/keyboard-resizable column with a
 * tab strip (shown from two open panels) over one body element. It renders no
 * panel itself: it publishes the body as the task's seat, and `TaskPanelInstances`
 * moves the open panels into it.
 */
export default function TaskDock({ taskId, covered, canDock, task, dev3 = false, paneWidth = 0 }: TaskDockProps) {
	const t = useT();
	const dock = useTaskDock(taskId);
	const hidden = useTaskDockHidden();
	const drawer = dev3 && paneWidth > 0 && paneWidth < DEV3_DRAWER_BELOW;
	const drawerOpen = useSyncExternalStore(subscribeTaskDocks, () => isTaskDockDrawerOpen(taskId));
	const away = drawer ? !drawerOpen : hidden;
	const registry = getTaskPanelsRegistry();
	const entries = useSyncExternalStore(registry.subscribe, registry.list);
	const tabs = dockedPanelIds(dock).map((id) => entries.find((entry) => entry.def.id === id)).filter((entry): entry is SlotEntry<TaskPanelDef> => !!entry);
	const addable = entries.filter((entry) => !dock.open.includes(entry.def.id) && panelOpenable(entry.def, task));
	const show = !covered && canDock && tabs.length > 0 && !away;

	// `dev3` can turn true after mount (the task record arrives later), so the key follows the prop.
	const widthKey = dev3 ? DEV3_WIDTH_KEY : WIDTH_KEY;
	const autoWidth = dev3 && storedWidth(DEV3_WIDTH_KEY) === null;
	const [width, setWidth] = useState(() => storedWidth(widthKey) ?? DEFAULT_WIDTH);

	// A wide dev3 dock gives its pinned panel (Session) a column of its own; the strip carries the rest.
	const pinnedTab = dev3 && !drawer && width >= PIN_FROM_WIDTH && tabs.length > 1 ? tabs.find((tab) => tab.def.pinned) : undefined;
	const stripTabs = pinnedTab ? tabs.filter((tab) => tab !== pinnedTab) : tabs;
	const active = resolveActiveTab(taskId, stripTabs.map((tab) => tab.def.id), dock.active);
	// A lone panel needs no strip unless it is closable or "+" has more to open: then the strip carries them.
	const showStrip = stripTabs.length > 1 || stripTabs.some((tab) => tab.def.closable !== false) || addable.length > 0;

	const [owner] = useState(() => ({}));
	const [body, setBody] = useState<HTMLDivElement | null>(null);
	const [pinnedBody, setPinnedBody] = useState<HTMLDivElement | null>(null);
	const pinnedId = pinnedTab?.def.id;
	useLayoutEffect(() => {
		const pinned = show && pinnedId && pinnedBody ? { panelId: pinnedId, element: pinnedBody } : null;
		setTaskDockSeat(taskId, owner, covered ? undefined : show ? body : null, { dockable: canDock, drawer, pinned });
	}, [taskId, owner, covered, show, body, canDock, drawer, pinnedId, pinnedBody]);
	useLayoutEffect(() => () => setTaskDockSeat(taskId, owner, undefined), [taskId, owner]);
	// A pane that widens past the drawer leaves it closed, so narrowing again starts with the chat at full width.
	useEffect(() => {
		if (!drawer) setTaskDockDrawerOpen(taskId, false, { moveFocus: false });
	}, [drawer, taskId]);

	const userSized = useRef(false);
	const loadedKey = useRef(widthKey);
	useLayoutEffect(() => {
		if (loadedKey.current === widthKey) return;
		loadedKey.current = widthKey;
		userSized.current = false;
		const stored = storedWidth(widthKey);
		if (stored !== null) setWidth(stored);
	}, [widthKey]);
	const [resizing, setResizing] = useState(false);
	const columnRef = useRef<HTMLDivElement>(null);
	const ghostRef = useRef<HTMLDivElement>(null);
	const sessionRef = useRef<ResizeSession | null>(null);

	useEffect(() => {
		if (dev3 && !userSized.current) return;
		try { localStorage.setItem(widthKey, String(Math.round(width))); } catch { /* ignore */ }
	}, [width, widthKey, dev3]);

	const clampWidth = useCallback((next: number) => {
		const total = columnRef.current?.parentElement?.clientWidth || window.innerWidth;
		return Math.min(total * MAX_RATIO, Math.max(MIN_WIDTH, next));
	}, []);

	/** Double-click on the handle: the default width back, and for a dev3 task the auto width that follows the pane. */
	const resetWidth = useCallback(() => {
		if (!dev3) {
			setWidth(clampWidth(DEFAULT_WIDTH));
			return;
		}
		userSized.current = false;
		try { localStorage.removeItem(DEV3_WIDTH_KEY); } catch { /* ignore */ }
		const total = columnRef.current?.parentElement?.clientWidth || window.innerWidth;
		setWidth(clampWidth(dev3AutoWidth(total)));
	}, [dev3, clampWidth]);

	const finishResize = useCallback((releaseCapture: boolean) => {
		const session = sessionRef.current;
		if (!session) return;
		sessionRef.current = null;
		if (session.rafId !== null) cancelAnimationFrame(session.rafId);
		if (session.moved) {
			userSized.current = true;
			setWidth(session.lastWidth);
		}
		setResizing(false);
		document.body.style.cursor = session.previousCursor;
		document.body.style.userSelect = session.previousUserSelect;
		if (releaseCapture && session.target.hasPointerCapture(session.pointerId)) {
			session.target.releasePointerCapture(session.pointerId);
		}
	}, []);

	const onResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		event.preventDefault();
		const startWidth = columnRef.current?.offsetWidth || width;
		event.currentTarget.setPointerCapture(event.pointerId);
		sessionRef.current = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startWidth,
			lastWidth: startWidth,
			target: event.currentTarget,
			moved: false,
			previousCursor: document.body.style.cursor,
			previousUserSelect: document.body.style.userSelect,
			rafId: null,
		};
		document.body.style.cursor = "col-resize";
		document.body.style.userSelect = "none";
		setResizing(true);
	}, [width]);

	// Resizing live would relayout the panel (an artifact iframe) and refit the
	// terminal (SIGWINCH → full TUI repaint) on every pointer move. Only a ghost
	// line follows the pointer; the real width lands once, on pointer up.
	const onResizeMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
		const session = sessionRef.current;
		if (!session || session.pointerId !== event.pointerId) return;
		if (event.clientX !== session.startX) session.moved = true;
		session.lastWidth = clampWidth(session.startWidth - (event.clientX - session.startX));
		if (session.rafId !== null) return;
		session.rafId = requestAnimationFrame(() => {
			session.rafId = null;
			if (ghostRef.current) ghostRef.current.style.right = `${session.lastWidth}px`;
		});
	}, [clampWidth]);

	useEffect(() => {
		if (!resizing) return;
		const finishForPointer = (event: PointerEvent) => {
			if (sessionRef.current?.pointerId !== event.pointerId) return;
			finishResize(true);
		};
		const finishForBlur = () => finishResize(true);
		const finishWhenHidden = () => {
			if (document.visibilityState === "hidden") finishResize(true);
		};
		window.addEventListener("pointerup", finishForPointer, true);
		window.addEventListener("pointercancel", finishForPointer, true);
		window.addEventListener("blur", finishForBlur);
		document.addEventListener("visibilitychange", finishWhenHidden);
		return () => {
			window.removeEventListener("pointerup", finishForPointer, true);
			window.removeEventListener("pointercancel", finishForPointer, true);
			window.removeEventListener("blur", finishForBlur);
			document.removeEventListener("visibilitychange", finishWhenHidden);
		};
	}, [resizing, finishResize]);

	useEffect(() => () => {
		const session = sessionRef.current;
		if (!session) return;
		if (session.rafId !== null) cancelAnimationFrame(session.rafId);
		document.body.style.cursor = session.previousCursor;
		document.body.style.userSelect = session.previousUserSelect;
	}, []);

	// A hide or show moves focus only when the dock had it (or its own button asked): to the Show
	// button after a hide, to the active tab after a show, to a tab "+" just opened.
	const showRef = useRef<HTMLButtonElement>(null);
	useLayoutEffect(() => {
		const want = peekTaskDockFocus();
		if (!want) return;
		if (want.target === "show") {
			if (!showRef.current) return;
			clearTaskDockFocus();
			showRef.current.focus();
			return;
		}
		if (!show || (want.taskId && want.taskId !== taskId)) return;
		clearTaskDockFocus();
		const id = want.panelId ?? active;
		const tab = id ? document.getElementById(tabDomId(taskId, id)) : null;
		(tab ?? columnRef.current?.querySelector<HTMLElement>('[data-testid="task-dock-hide"]'))?.focus();
	});

	useEffect(() => {
		if (!show || drawer) return;
		const container = columnRef.current?.parentElement;
		const clamp = () => {
			const total = container?.clientWidth || window.innerWidth;
			const share = autoWidth && !userSized.current ? dev3AutoWidth(total) : null;
			setWidth((current) => Math.min(total * MAX_RATIO, Math.max(MIN_WIDTH, share ?? current)));
		};
		clamp();
		window.addEventListener("resize", clamp);
		let observer: ResizeObserver | null = null;
		if (typeof ResizeObserver !== "undefined" && container) {
			observer = new ResizeObserver(clamp);
			observer.observe(container);
		}
		return () => {
			window.removeEventListener("resize", clamp);
			observer?.disconnect();
		};
	}, [show, autoWidth, drawer]);

	// A drawer closes on Escape inside it, and once the user works outside it (a click or focus in the chat).
	useEffect(() => {
		if (!drawer || !show) return;
		const pane = columnRef.current?.closest("[data-task-workspace]");
		const outside = (target: EventTarget | null) => {
			const node = target as Node | null;
			return !!node && !!pane?.contains(node) && !columnRef.current?.contains(node);
		};
		const close = (event: Event) => {
			if (outside(event.target)) setTaskDockDrawerOpen(taskId, false, { moveFocus: false });
		};
		document.addEventListener("pointerdown", close, true);
		document.addEventListener("focusin", close);
		return () => {
			document.removeEventListener("pointerdown", close, true);
			document.removeEventListener("focusin", close);
		};
	}, [drawer, show, taskId]);

	if (!show) {
		if (covered || !canDock || tabs.length === 0 || !away) return null;
		return <ShowDockButton taskId={taskId} buttonRef={showRef} floating={dev3} drawer={drawer} panels={tabs.map((tab) => tab.def)} />;
	}
	const strip = showStrip && <DockTabs taskId={taskId} tabs={stripTabs} active={active} addable={addable} />;
	const bodyElement = (
		<div
			ref={setBody}
			data-testid="task-dock-body"
			{...{ [DOCK_BODY_ATTR]: taskId }}
			role={showStrip ? "tabpanel" : undefined}
			id={showStrip ? `task-dock-panel-${taskId}` : undefined}
			aria-labelledby={showStrip && active ? tabDomId(taskId, active) : undefined}
			className="min-h-0 flex-1 flex flex-col"
		/>
	);
	if (drawer) {
		return (
			<div
				ref={columnRef}
				data-testid="task-dock"
				data-drawer=""
				role="complementary"
				aria-label={t("taskDock.tabs")}
				{...{ [DOCK_REGION_ATTR]: "" }}
				onKeyDown={(event) => {
					if (event.key !== "Escape" || event.defaultPrevented) return;
					event.preventDefault();
					const back = takeTaskDockDrawerReturn(taskId);
					setTaskDockDrawerOpen(taskId, false, { moveFocus: !back });
					back?.focus();
				}}
				className="absolute right-0 top-0 bottom-0 z-30 flex min-h-0 flex-col overflow-hidden bg-raised shadow-[-1px_0_0_rgb(var(--border-default)),-16px_0_32px_-16px_rgb(0_0_0/0.45)]"
				style={{ width: "min(520px, 62%)" }}
			>
				{strip}
				{bodyElement}
			</div>
		);
	}
	return (
		<>
			{resizing && (
				<div data-testid="task-dock-resize-shield" aria-hidden="true" className="absolute inset-0 z-[60] cursor-col-resize">
					<div ref={ghostRef} data-testid="task-dock-resize-ghost" className="absolute top-0 bottom-0 w-[2px] bg-accent" style={{ right: width }} />
				</div>
			)}
			<div
				className={`group flex w-[7px] flex-shrink-0 touch-none cursor-col-resize items-center justify-center transition-colors hover:bg-accent/10 focus-visible:bg-accent/10 focus-visible:outline-none ${resizing ? "bg-accent/15" : ""}`}
				onPointerDown={onResizeStart}
				onPointerMove={onResizeMove}
				onPointerUp={() => finishResize(true)}
				onPointerCancel={() => finishResize(true)}
				onLostPointerCapture={() => finishResize(false)}
				onDoubleClick={resetWidth}
				onKeyDown={(event) => {
					if (event.key === "ArrowLeft") { event.preventDefault(); userSized.current = true; setWidth((current) => clampWidth(current + 24)); }
					else if (event.key === "ArrowRight") { event.preventDefault(); userSized.current = true; setWidth((current) => clampWidth(current - 24)); }
				}}
				role="separator"
				{...{ [DOCK_REGION_ATTR]: "" }}
				tabIndex={0}
				aria-orientation="vertical"
				aria-label={t("taskDock.resize")}
				aria-valuemin={MIN_WIDTH}
				aria-valuemax={Math.round((columnRef.current?.parentElement?.clientWidth || window.innerWidth) * MAX_RATIO)}
				aria-valuenow={Math.round(width)}
			>
				<div className={`h-8 w-[3px] rounded-full transition-colors group-hover:bg-accent group-focus-visible:bg-accent ${resizing ? "bg-accent" : "bg-fg-muted/60"}`} />
			</div>
			<div
				ref={columnRef}
				data-testid="task-dock"
				{...{ [DOCK_REGION_ATTR]: "" }}
				className={`min-h-0 min-w-0 flex-shrink-0 overflow-hidden flex ${dev3 ? "bg-raised" : ""}`}
				style={{ width }}
			>
				{pinnedTab && (
					<div data-testid="task-dock-pinned" role="region" aria-label={panelTitle(pinnedTab.def, t)} className="flex min-h-0 flex-shrink-0 flex-col border-r border-edge" style={{ width: PINNED_WIDTH }}>
						<div className="flex flex-shrink-0 items-center border-b border-edge bg-raised px-1.5 py-1">
							<span className="flex h-7 min-w-0 items-center px-2.5 text-xs font-medium text-fg">
								<PanelTitle def={pinnedTab.def} taskId={taskId} title={panelTitle(pinnedTab.def, t)} />
							</span>
						</div>
						<div ref={setPinnedBody} className="min-h-0 flex-1 flex flex-col" />
					</div>
				)}
				<div className="flex min-h-0 min-w-0 flex-1 flex-col">
					{strip}
					{bodyElement}
				</div>
			</div>
		</>
	);
}


function DockTabs({ taskId, tabs, active, addable }: { taskId: string; tabs: readonly SlotEntry<TaskPanelDef>[]; active: string | null; addable: readonly SlotEntry<TaskPanelDef>[] }) {
	const t = useT();
	const { visible, more } = splitDockTabs(tabs, active);
	const stripRef = useRef<HTMLDivElement>(null);
	function onKeyDown(event: React.KeyboardEvent) {
		const buttons = Array.from(stripRef.current?.querySelectorAll<HTMLButtonElement>('[role="tab"]') ?? []);
		const current = buttons.indexOf(document.activeElement as HTMLButtonElement);
		if (current < 0) return;
		if (event.key === "Delete") {
			const tab = visible[current];
			if (tab && tab.def.closable !== false) {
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
		<div className="flex flex-shrink-0 items-center gap-0.5 border-b border-edge bg-raised px-1.5 py-1">
			<div ref={stripRef} role="tablist" aria-label={t("taskDock.tabs")} onKeyDown={onKeyDown} className="flex min-w-0 flex-1 items-center gap-0.5">
				{visible.map((tab) => {
					const selected = tab.def.id === active;
					const title = panelTitle(tab.def, t);
					return (
						<div
							key={tab.def.id}
							role="presentation"
							className={`flex min-w-0 items-center rounded-md transition-colors ${selected ? "bg-elevated text-fg" : "text-fg-3 hover:bg-raised-hover hover:text-fg"}`}
						>
							<button
								type="button"
								role="tab"
								id={tabDomId(taskId, tab.def.id)}
								aria-selected={selected}
								aria-controls={selected ? `task-dock-panel-${taskId}` : undefined}
								tabIndex={selected ? 0 : -1}
								onClick={() => activateTaskPanel(taskId, tab.def.id, { remember: !tab.def.foldable })}
								className="flex min-w-0 items-center px-2.5 py-1 text-xs font-medium"
							>
								<PanelTitle def={tab.def} taskId={taskId} title={title} />
							</button>
							{tab.def.closable !== false && (
								// Mouse affordance only: keyboard users close the focused tab with Delete.
								<button
									type="button"
									tabIndex={-1}
									onClick={() => closeTaskPanel(taskId, tab.def.id)}
									aria-label={t("taskDock.closeTab", { title })}
									title={t("taskDock.closeTab", { title })}
									className="mr-1 flex h-4 w-4 flex-shrink-0 items-center justify-center rounded text-fg-muted hover:bg-overlay-hover hover:text-fg"
								>
									<span aria-hidden="true" className="text-sm leading-none">×</span>
								</button>
							)}
						</div>
					);
				})}
			</div>
			{more.length > 0 && <MoreTabs taskId={taskId} tabs={more} />}
			{addable.length > 0 && <AddPanel taskId={taskId} panels={addable} />}
			<HideDockButton taskId={taskId} />
		</div>
	);
}

const BADGE = "ml-1.5 flex-shrink-0 rounded-full bg-warning/20 px-1.5 text-micro font-bold leading-4 tabular-nums text-warning-strong";

/** A tab's title and its count (Session: what waits on the user); the count's meaning is read with the title. */
function PanelTitle({ def, taskId, title }: { def: TaskPanelDef; taskId: string; title: string }) {
	if (!def.badge) return <span className="truncate">{title}</span>;
	return <BadgedTitle def={def} taskId={taskId} title={title} />;
}

function BadgedTitle({ def, taskId, title }: { def: TaskPanelDef; taskId: string; title: string }) {
	const t = useT();
	const count = useSyncExternalStore(def.badge!.subscribe, () => panelBadgeCount(def, taskId));
	return (
		<>
			<span className="truncate">
				{title}
				{count > 0 && <span className="sr-only">{`, ${badgeLabel(def, t, count)}`}</span>}
			</span>
			{count > 0 && <span aria-hidden="true" data-testid="task-dock-badge" className={BADGE}>{count}</span>}
		</>
	);
}

function badgeLabel(def: TaskPanelDef, t: TFunction, count: number): string {
	try {
		return def.badge!.label(t, count);
	} catch {
		return String(count);
	}
}

/** The open panels' counts added up, for the Show pill while the dock is hidden. */
function useBadgeTotal(taskId: string, panels: readonly TaskPanelDef[]): number {
	const badged = useRef<TaskPanelDef[]>([]);
	badged.current = panels.filter((def) => def.badge);
	const key = badged.current.map((def) => def.id).join("\u0000");
	const subscribe = useCallback((onChange: () => void) => {
		const offs = badged.current.map((def) => def.badge!.subscribe(onChange));
		return () => offs.forEach((off) => off());
		// eslint-disable-next-line react-hooks/exhaustive-deps -- resubscribe when the badged panels change
	}, [key]);
	return useSyncExternalStore(subscribe, () => badged.current.reduce((sum, def) => sum + panelBadgeCount(def, taskId), 0));
}

function useToggleKeys(): string {
	useKeymapVersion();
	return paletteShortcutKeys(TOGGLE_DOCK_SHORTCUT, isMac(), isRemote());
}

function PlusGlyph() {
	return (
		<svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
			<path d="M8 3.5v9M3.5 8h9" />
		</svg>
	);
}

function PanelGlyph() {
	return (
		<svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.5" strokeLinejoin="round">
			<rect x="2" y="3" width="12" height="10" rx="2" />
			<path d="M9.5 3v10" />
		</svg>
	);
}

const STRIP_ICON_BUTTON = "flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-fg-3 transition-[color,background-color,transform] duration-150 ease-out hover:bg-raised-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 motion-safe:active:scale-[0.96]";

function withKeys(label: string, keys: string): string {
	return keys ? `${label} (${keys})` : label;
}

function HideDockButton({ taskId }: { taskId: string }) {
	const t = useT();
	const keys = useToggleKeys();
	const label = t("taskDock.hide");
	return (
		<button type="button" onClick={() => setTaskDockShown(taskId, false, { moveFocus: true })} aria-label={label} title={withKeys(label, keys)} data-testid="task-dock-hide" className={STRIP_ICON_BUTTON}>
			<PanelGlyph />
		</button>
	);
}

/**
 * While the user has the dock hidden, the one way back besides the shortcut. Over a conversation it
 * floats top right in the empty margin; beside a terminal it takes a thin rail of its own, so it never
 * covers terminal cells.
 */
function ShowDockButton({ taskId, buttonRef, floating, drawer, panels }: { taskId: string; buttonRef: React.RefObject<HTMLButtonElement | null>; floating: boolean; drawer: boolean; panels: readonly TaskPanelDef[] }) {
	const t = useT();
	const keys = useToggleKeys();
	const waiting = useBadgeTotal(taskId, panels);
	// An agent brought a panel to the front of the closed drawer: a dot says so, the drawer stays shut.
	const unseen = useSyncExternalStore(subscribeTaskDocks, () => drawer && isTaskDockDrawerUnseen(taskId));
	const label = withKeys(t("taskDock.show"), keys);
	const show = () => setTaskDockShown(taskId, true, { moveFocus: true });
	if (!floating) {
		return (
			<div className="flex w-9 flex-shrink-0 justify-center border-l border-edge pt-1.5">
				<button ref={buttonRef} type="button" onClick={show} aria-label={t("taskDock.show")} title={label} data-testid="task-dock-show" {...{ [DOCK_REGION_ATTR]: "" }} className={STRIP_ICON_BUTTON}>
					<PanelGlyph />
				</button>
			</div>
		);
	}
	return (
		<button
			ref={buttonRef}
			type="button"
			onClick={show}
			aria-label={[unseen ? t("taskDock.showUnseen") : t("taskDock.show"), waiting > 0 && t.plural("taskDock.showWaiting", waiting)].filter(Boolean).join(", ")}
			aria-expanded={drawer ? false : undefined}
			title={label}
			data-testid="task-dock-show"
			{...{ [DOCK_REGION_ATTR]: "" }}
			className="absolute right-3 top-2 z-20 flex items-center gap-1.5 whitespace-nowrap rounded-full bg-raised px-2.5 py-1 text-xs text-fg-2 shadow-[0_0_0_1px_rgb(var(--border-default)),0_4px_12px_-4px_rgb(0_0_0/0.35)] transition-[color,box-shadow,transform] duration-150 ease-out hover:text-fg hover:shadow-[0_0_0_1px_rgb(var(--border-active)),0_6px_16px_-4px_rgb(0_0_0/0.4)] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 motion-safe:active:scale-[0.96]"
		>
			<PanelGlyph />
			{t("taskDock.showShort")}
			{keys && <kbd className="rounded border border-edge px-1 font-sans text-micro text-fg-3">{keys}</kbd>}
			{waiting > 0 && <span aria-hidden="true" data-testid="task-dock-show-badge" className={`${BADGE} -ml-0.5`}>{waiting}</span>}
			{unseen && <span aria-hidden="true" data-testid="task-dock-show-unseen" className="absolute -right-0.5 -top-0.5 h-2 w-2 rounded-full bg-accent shadow-[0_0_0_2px_rgb(var(--surface-raised))]" />}
		</button>
	);
}

function AddPanel({ taskId, panels }: { taskId: string; panels: readonly SlotEntry<TaskPanelDef>[] }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	return (
		<div className="relative flex-shrink-0">
			<button
				ref={triggerRef}
				type="button"
				onClick={() => setOpen((value) => !value)}
				onKeyDown={(event) => {
					if (event.key === "ArrowDown" && !open) {
						event.preventDefault();
						setOpen(true);
					}
				}}
				aria-label={t("taskDock.openPanel")}
				title={t("taskDock.openPanel")}
				aria-haspopup="menu"
				aria-expanded={open}
				data-testid="task-dock-add"
				className={`${STRIP_ICON_BUTTON} ${open ? "bg-elevated text-fg" : ""}`}
			>
				<PlusGlyph />
			</button>
			{open && (
				<PanelMenu
					items={panels}
					triggerRef={triggerRef}
					onDismiss={() => setOpen(false)}
					onPick={(id) => {
						openTaskPanel(taskId, id, { reveal: true });
						requestTaskDockTabFocus(taskId, id);
					}}
				/>
			)}
		</div>
	);
}

function MoreTabs({ taskId, tabs }: { taskId: string; tabs: readonly SlotEntry<TaskPanelDef>[] }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	return (
		<div className="relative flex-shrink-0">
			<button
				ref={triggerRef}
				type="button"
				onClick={() => setOpen((value) => !value)}
				onKeyDown={(event) => {
					if (event.key === "ArrowDown" && !open) {
						event.preventDefault();
						setOpen(true);
					}
				}}
				aria-label={t("slots.more")}
				title={t("slots.more")}
				aria-haspopup="menu"
				aria-expanded={open}
				className={`flex items-center rounded-lg border px-1.5 py-1 transition-[color,background-color,border-color,transform] duration-150 ease-out motion-safe:active:scale-[0.96] ${
					open ? "text-fg bg-elevated border-edge-active" : "text-fg-2 border-edge bg-raised/60 hover:text-fg hover:bg-elevated hover:border-edge-active"
				}`}
			>
				<OverflowDotsIcon className="h-4 w-4" />
			</button>
			{open && <PanelMenu items={tabs} triggerRef={triggerRef} onDismiss={() => setOpen(false)} onPick={(id) => {
				activateTaskPanel(taskId, id, { remember: !tabs.find((tab) => tab.def.id === id)?.def.foldable });
				requestTaskDockTabFocus(taskId, id);
			}} />}
		</div>
	);
}

function PanelMenu({ items, triggerRef, onDismiss, onPick }: {
	items: readonly SlotEntry<TaskPanelDef>[];
	triggerRef: React.RefObject<HTMLButtonElement | null>;
	onDismiss: () => void;
	onPick: (panelId: string) => void;
}) {
	const t = useT();
	const menuRef = useRef<HTMLDivElement>(null);
	// Escape leaves focus in the menu it removes: hand it to the trigger, or a drawer is left with focus on <body>.
	const dismiss = useCallback(() => {
		const hadFocus = !!menuRef.current?.contains(document.activeElement);
		onDismiss();
		if (hadFocus) triggerRef.current?.focus();
	}, [onDismiss, triggerRef]);
	useOverlayLayer(menuRef, { onDismiss: dismiss, triggerRef, autoFocus: true });
	useEffect(() => {
		function onMouseDown(event: MouseEvent) {
			const target = event.target as Node;
			if (menuRef.current?.contains(target) || triggerRef.current?.contains(target)) return;
			onDismiss();
		}
		document.addEventListener("mousedown", onMouseDown);
		return () => document.removeEventListener("mousedown", onMouseDown);
	}, [onDismiss, triggerRef]);
	function onKeyDown(event: React.KeyboardEvent) {
		const items = Array.from(menuRef.current?.querySelectorAll<HTMLElement>('[role="menuitem"]') ?? []);
		if (items.length === 0) return;
		const current = items.indexOf(document.activeElement as HTMLElement);
		let next: number | null = null;
		if (event.key === "ArrowDown") next = (current + 1) % items.length;
		else if (event.key === "ArrowUp") next = current <= 0 ? items.length - 1 : current - 1;
		else if (event.key === "Home") next = 0;
		else if (event.key === "End") next = items.length - 1;
		else if (event.key === "Tab") {
			onDismiss();
			return;
		}
		if (next === null) return;
		event.preventDefault();
		items[next].focus();
	}
	return (
		<div ref={menuRef} role="menu" onKeyDown={onKeyDown} className="absolute right-0 top-full z-50 mt-1 min-w-44 rounded-xl border border-edge bg-overlay py-1 shadow-2xl">
			{items.map((tab, index) => (
				<button
					key={tab.def.id}
					type="button"
					role="menuitem"
					data-overlay-autofocus={index === 0 ? "" : undefined}
					onClick={() => {
						onPick(tab.def.id);
						onDismiss();
						triggerRef.current?.focus();
					}}
					className="block w-full truncate px-3 py-1.5 text-left text-sm text-fg-2 hover:bg-overlay-hover hover:text-fg"
				>
					{panelTitle(tab.def, t)}
				</button>
			))}
		</div>
	);
}
