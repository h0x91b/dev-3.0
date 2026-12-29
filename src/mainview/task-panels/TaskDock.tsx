import "../harness/conversation.css";
import { useCallback, useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";
import { HarnessIcon } from "../harness/HarnessIcon";
import { useT, type TFunction } from "../i18n";
import type { Task } from "../../shared/types";
import { useOverlayLayer } from "../utils/useOverlayLayer";
import { OverflowDotsIcon } from "../components/HeaderIcons";
import { PanelRightIcon } from "../components/TaskIcons";
import { paletteShortcutKeys } from "../keymap";
import { useKeymapVersion } from "../keymap-store";
import { isMac, isRemote } from "../utils/platform";
import { isBuiltinItem, type SlotEntry } from "../plugins/slot-registry";
import { activateTaskPanel, clearTaskDockFocus, closeTaskPanel, DOCK_BODY_ATTR, DOCK_REGION_ATTR, dockedPanelIds, isTaskDockDrawerOpen, isTaskDockDrawerUnseen, openTaskPanel, peekTaskDockFocus, requestTaskDockTabFocus, resolveActiveTab, setTaskDockDrawerOpen, setTaskDockSeat, setTaskDockShown, subscribeTaskDocks, tabDomId, takeTaskDockDrawerReturn, setTaskDockSide, useTaskDock, useTaskDockHidden, useTaskDockSide } from "./dock-store";
import { holdCursor, useDockDrag } from "./dock-drag";
import { TOGGLE_DOCK_SHORTCUT } from "./side-panels-shortcut";
import { getTaskPanelsRegistry, panelBadgeCount, panelClosable, panelOpenable, panelTitle, type TaskPanelBadge, type TaskPanelDef } from "./registry";

const DEFAULT_WIDTH = 560;
const MIN_WIDTH = 360;
/** A dev3 task's dock until the user sizes it: compact on every monitor, the chat takes the rest. */
export const DEV3_AUTO_WIDTH = 400;
/** What a dev3 dock leaves the chat and the resize handle, whatever width was saved. */
export const DEV3_CHAT_MIN = 560;
/** A dev3 pane narrower than this shows its dock as a drawer over the chat. */
export const DEV3_DRAWER_BELOW = 1180;
/** So does a wider pane when a pinned Explorer leaves less than this: a minimal dock beside a minimal chat. */
const DEV3_DRAWER_BELOW_FREE = MIN_WIDTH + DEV3_CHAT_MIN;
/** A pinned panel's column, and the dock width from which it gets one (its column plus room for the tab in front). */
const PINNED_WIDTH = 380;
export const PIN_FROM_WIDTH = 900;
const MAX_RATIO = 0.8;
/** Predates the dock (it was the artifact panel's), kept so nobody's width resets. */
const WIDTH_KEY = "dev3-artifact-panel-width";
/** A dev3 task's own width, written only when the user sizes the dock: until then it is `DEV3_AUTO_WIDTH`. */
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
	release: () => void;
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
	/** The workspace pane's width, 0 before it is measured. Picks a dev3 dock's column or drawer, together with `explorerWidth`. */
	paneWidth?: number;
	/** The part of the pane a pinned Explorer on screen takes: a dev3 dock shares only the rest with the chat. */
	explorerWidth?: number;
}

/** The widest a dock may be in a pane `total` px wide; a dev3 dock also leaves the chat `DEV3_CHAT_MIN`. */
export function maxDockWidth(total: number, dev3: boolean): number {
	const share = total * MAX_RATIO;
	return Math.max(MIN_WIDTH, dev3 ? Math.min(share, total - DEV3_CHAT_MIN) : share);
}

/**
 * The width a dev3 dock shows: the user's choice, or the auto width when there is none, fitted to the pane at
 * render time. The choice itself is kept, so a narrow window never overwrites it and a wide one restores it.
 */
export function dev3DockWidth(chosen: number | null, total: number): number {
	return Math.min(maxDockWidth(total, true), Math.max(MIN_WIDTH, chosen ?? DEV3_AUTO_WIDTH));
}

/**
 * The task workspace's side dock: a drag/keyboard-resizable column, on the side
 * the user chose (moved with CSS `order`, so nothing remounts), with a
 * tab strip (shown from two open panels) over one body element. It renders no
 * panel itself: it publishes the body as the task's seat, and `TaskPanelInstances`
 * moves the open panels into it.
 */
export default function TaskDock({ taskId, covered, canDock, task, dev3 = false, paneWidth = 0, explorerWidth = 0 }: TaskDockProps) {
	const t = useT();
	const dock = useTaskDock(taskId);
	const hidden = useTaskDockHidden(taskId);
	const side = useTaskDockSide();
	const left = side === "left";
	const taken = dev3 ? explorerWidth : 0;
	const drawer = dev3 && paneWidth > 0 && (paneWidth < DEV3_DRAWER_BELOW || paneWidth - taken < DEV3_DRAWER_BELOW_FREE);
	const drawerOpen = useSyncExternalStore(subscribeTaskDocks, () => isTaskDockDrawerOpen(taskId));
	const away = drawer ? !drawerOpen : hidden;
	const registry = getTaskPanelsRegistry();
	const entries = useSyncExternalStore(registry.subscribe, registry.list);
	const tabs = dockedPanelIds(dock).map((id) => entries.find((entry) => entry.def.id === id)).filter((entry): entry is SlotEntry<TaskPanelDef> => !!entry);
	const addable = entries.filter((entry) => !dock.open.includes(entry.def.id) && panelOpenable(entry.def, task, taskId));
	const show = !covered && canDock && tabs.length > 0 && !away;

	// `dev3` can turn true after mount (the task record arrives later), so the key follows the prop.
	const widthKey = dev3 ? DEV3_WIDTH_KEY : WIDTH_KEY;
	const [width, setWidth] = useState(() => storedWidth(widthKey) ?? DEFAULT_WIDTH);
	const userSized = useRef(false);
	// A terminal task's dock keeps `width` fitted to the pane; a dev3 one fits it here and keeps the user's choice.
	const paneTotal = (paneWidth || window.innerWidth) - taken;
	const front = tabs.find((tab) => tab.def.id === dock.active);
	const chosen = userSized.current || storedWidth(DEV3_WIDTH_KEY) !== null;
	const shown = dev3 ? dev3DockWidth(chosen ? width : (front?.def.autoWidth ?? null), paneTotal) : width;

	// A wide dev3 dock gives its pinned panel (Session) a column of its own; the strip carries the rest.
	const pinnedTab = dev3 && !drawer && shown >= PIN_FROM_WIDTH && tabs.length > 1 ? tabs.find((tab) => tab.def.pinned) : undefined;
	const stripTabs = pinnedTab ? tabs.filter((tab) => tab !== pinnedTab) : tabs;
	const active = resolveActiveTab(taskId, stripTabs.map((tab) => tab.def.id), dock.active);
	// A lone panel needs no strip unless it is closable or "+" has more to open. A dev3 dock always has one: it carries Hide.
	const showStrip = dev3 || stripTabs.length > 1 || stripTabs.some((tab) => panelClosable(tab.def, taskId)) || addable.length > 0;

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
	const drag = useDockDrag(columnRef, side);

	useEffect(() => {
		if (dev3 && !userSized.current) return;
		try { localStorage.setItem(widthKey, String(Math.round(width))); } catch { /* ignore */ }
	}, [width, widthKey, dev3]);

	const clampWidth = useCallback((next: number) => {
		const total = (columnRef.current?.parentElement?.clientWidth || window.innerWidth) - taken;
		return Math.min(maxDockWidth(total, dev3), Math.max(MIN_WIDTH, next));
	}, [dev3, taken]);

	/** Double-click on the handle: the default width back, and for a dev3 task the auto width. */
	const resetWidth = useCallback(() => {
		if (!dev3) {
			setWidth(clampWidth(DEFAULT_WIDTH));
			return;
		}
		userSized.current = false;
		try { localStorage.removeItem(DEV3_WIDTH_KEY); } catch { /* ignore */ }
		setWidth(DEV3_AUTO_WIDTH);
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
		session.release();
		if (releaseCapture && session.target.hasPointerCapture(session.pointerId)) {
			session.target.releasePointerCapture(session.pointerId);
		}
	}, []);

	const onResizeStart = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
		if (event.button !== 0) return;
		event.preventDefault();
		const startWidth = columnRef.current?.offsetWidth || shown;
		event.currentTarget.setPointerCapture(event.pointerId);
		sessionRef.current = {
			pointerId: event.pointerId,
			startX: event.clientX,
			startWidth,
			lastWidth: startWidth,
			target: event.currentTarget,
			moved: false,
			release: holdCursor("col-resize"),
			rafId: null,
		};
		setResizing(true);
	}, [shown]);

	// Resizing live would relayout the panel (an artifact iframe) and refit the
	// terminal (SIGWINCH → full TUI repaint) on every pointer move. Only a ghost
	// line follows the pointer; the real width lands once, on pointer up.
	const onResizeMove = useCallback((event: React.PointerEvent<HTMLDivElement>) => {
		const session = sessionRef.current;
		if (!session || session.pointerId !== event.pointerId) return;
		if (event.clientX !== session.startX) session.moved = true;
		const travel = event.clientX - session.startX;
		session.lastWidth = clampWidth(session.startWidth + (left ? travel : -travel));
		if (session.rafId !== null) return;
		session.rafId = requestAnimationFrame(() => {
			session.rafId = null;
			if (ghostRef.current) ghostRef.current.style[side] = `${session.lastWidth}px`;
		});
	}, [clampWidth, left, side]);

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
		session.release();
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
		if (!show || drawer || dev3) return;
		const container = columnRef.current?.parentElement;
		const clamp = () => {
			const total = container?.clientWidth || window.innerWidth;
			setWidth((current) => Math.min(maxDockWidth(total, false), Math.max(MIN_WIDTH, current)));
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
	}, [show, drawer, dev3]);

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
		return <ShowDockButton dev3={dev3} taskId={taskId} buttonRef={showRef} drawer={drawer} panels={tabs.map((tab) => tab.def)} />;
	}
	const strip = showStrip && <DockTabs dev3={dev3} taskId={taskId} tabs={stripTabs} active={active} addable={addable} dragProps={drag.strip} />;
	const previewWidth = columnRef.current?.offsetWidth || shown;
	const dragShield = drag.over && (
		<div data-testid="task-dock-drag-shield" aria-hidden="true" className="absolute inset-0 z-[60] cursor-grabbing">
			<div data-testid="task-dock-drag-preview" data-side={drag.over} className="absolute top-0 bottom-0 bg-accent/10 ring-2 ring-inset ring-accent/60" style={drag.over === "left" ? { left: 0, width: previewWidth } : { right: 0, width: previewWidth }} />
		</div>
	);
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
			<>
				{dragShield}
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
					className={`glass-bar absolute top-0 bottom-0 z-30 flex min-h-0 flex-col overflow-hidden ${left ? "left-0 shadow-[1px_0_0_rgb(var(--border-default)),16px_0_32px_-16px_rgb(0_0_0/0.45)]" : "right-0 shadow-[-1px_0_0_rgb(var(--border-default)),-16px_0_32px_-16px_rgb(0_0_0/0.45)]"}`}
					style={{ width: "min(520px, 62%)" }}
				>
					{strip}
					{bodyElement}
				</div>
			</>
		);
	}
	return (
		<>
			{dragShield}
			{resizing && (
				<div data-testid="task-dock-resize-shield" aria-hidden="true" className="absolute inset-0 z-[60] cursor-col-resize">
					<div ref={ghostRef} data-testid="task-dock-resize-ghost" className="absolute top-0 bottom-0 w-[2px] bg-accent" style={left ? { left: shown } : { right: shown }} />
				</div>
			)}
			<div
				className={`group flex w-[7px] flex-shrink-0 touch-none cursor-col-resize items-center justify-center transition-colors hover:bg-accent/10 focus-visible:bg-accent/10 focus-visible:outline-none ${resizing ? "bg-accent/15" : ""}`}
				style={left ? { order: -1 } : undefined}
				onPointerDown={onResizeStart}
				onPointerMove={onResizeMove}
				onPointerUp={() => finishResize(true)}
				onPointerCancel={() => finishResize(true)}
				onLostPointerCapture={() => finishResize(false)}
				onDoubleClick={resetWidth}
				onKeyDown={(event) => {
					if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
					event.preventDefault();
					userSized.current = true;
					// An arrow moves the handle that way: away from the dock's edge widens it.
					setWidth(clampWidth(shown + ((event.key === "ArrowLeft") !== left ? 24 : -24)));
				}}
				role="separator"
				{...{ [DOCK_REGION_ATTR]: "" }}
				tabIndex={0}
				aria-orientation="vertical"
				aria-label={t("taskDock.resize")}
				aria-valuemin={MIN_WIDTH}
				aria-valuemax={Math.round(maxDockWidth((columnRef.current?.parentElement?.clientWidth || window.innerWidth) - taken, dev3))}
				aria-valuenow={Math.round(shown)}
			>
				<div className={`h-8 w-[3px] rounded-full transition-colors group-hover:bg-accent group-focus-visible:bg-accent ${resizing ? "bg-accent" : "bg-fg-muted/60"}`} />
			</div>
			<div
				ref={columnRef}
				data-testid="task-dock"
				{...{ [DOCK_REGION_ATTR]: "" }}
				className={`min-h-0 min-w-0 flex-shrink-0 overflow-hidden flex bg-glass-panel`}
				style={{ width: shown, order: left ? -2 : undefined }}
			>
				{pinnedTab && (
					<div data-testid="task-dock-pinned" role="region" aria-label={panelTitle(pinnedTab.def, t)} className={`flex min-h-0 flex-shrink-0 flex-col border-edge ${left ? "border-l" : "border-r"}`} style={{ width: PINNED_WIDTH, order: left ? 1 : undefined }}>
						<div className="flex flex-shrink-0 items-center border-b border-edge px-1.5 py-1">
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


function DockTabs({ dev3, taskId, tabs, active, addable, dragProps }: { dev3: boolean; taskId: string; tabs: readonly SlotEntry<TaskPanelDef>[]; active: string | null; addable: readonly SlotEntry<TaskPanelDef>[]; dragProps: ReturnType<typeof useDockDrag>["strip"] }) {
	const t = useT();
	const { visible, more } = splitDockTabs(tabs, active);
	usePanelStatuses(taskId, tabs.map((tab) => tab.def));
	const stripRef = useRef<HTMLDivElement>(null);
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
		<div {...dragProps} data-testid="task-dock-strip" className="flex flex-shrink-0 select-none items-center gap-0.5 border-b border-edge px-1.5 py-1">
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
			{more.length > 0 && <MoreTabs dev3={dev3} taskId={taskId} tabs={more} />}
			{addable.length > 0 && <AddPanel dev3={dev3} taskId={taskId} panels={addable} />}
			<MoveDockButton />
			<HideDockButton dev3={dev3} taskId={taskId} />
		</div>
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

/** For the Show rail while the dock is hidden: the open panels' counts added up, and what their dots say. */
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

function PlusGlyph() {
	return (
		<svg aria-hidden="true" viewBox="0 0 16 16" className="h-4 w-4" fill="none" stroke="currentColor" strokeWidth="1.6" strokeLinecap="round">
			<path d="M8 3.5v9M3.5 8h9" />
		</svg>
	);
}

/** The Active Tasks sidebar's own toggle (`sidebar-hide`), mirrored: same 20 px box and ink, a 28 px hit area. */
const PANEL_TOGGLE_BUTTON = "task-anim relative inline-flex h-5 w-5 flex-shrink-0 items-center justify-center rounded text-fg-muted transition-[color,background-color,scale] duration-150 ease-out after:absolute after:-inset-1 after:content-[''] hover:bg-fg/5 hover:text-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 active:scale-[0.96]";

const STRIP_ICON_BUTTON = "flex h-7 w-7 flex-shrink-0 items-center justify-center rounded-md text-fg-3 transition-[color,background-color,transform] duration-150 ease-out hover:bg-raised-hover hover:text-fg focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 motion-safe:active:scale-[0.96]";

function withKeys(label: string, keys: string): string {
	return keys ? `${label} (${keys})` : label;
}

function MoveDockButton() {
	const t = useT();
	const left = useTaskDockSide() === "left";
	const label = t(left ? "taskDock.moveRight" : "taskDock.moveLeft");
	// The margins keep its 28 px hit area off its neighbours'.
	return (
		<button type="button" onClick={() => setTaskDockSide(left ? "right" : "left")} aria-label={label} title={label} data-testid="task-dock-move" data-dock-nodrag="" className={`ml-0.5 mr-1.5 ${PANEL_TOGGLE_BUTTON}`}>
			<HarnessIcon name={left ? "panel-right" : "panel-left"} className="size-3.5" />
		</button>
	);
}

function HideDockButton({ dev3, taskId }: { dev3: boolean; taskId: string }) {
	const t = useT();
	const left = useTaskDockSide() === "left";
	const keys = useToggleKeys();
	const label = t("taskDock.hide");
	return (
		<button type="button" onClick={() => setTaskDockShown(taskId, false, { moveFocus: true })} aria-label={label} title={withKeys(label, keys)} data-testid="task-dock-hide" data-dock-nodrag="" className={PANEL_TOGGLE_BUTTON}>
			{dev3 ? <HarnessIcon name={left ? "panel-left-close" : "panel-right-close"} className="size-3.5" /> : <PanelRightIcon open className={`h-3.5 w-3.5 ${left ? "-scale-x-100" : ""}`} />}
		</button>
	);
}

/**
 * While the user has the dock hidden, the one way back besides the shortcut: a thin rail of its own, so it never
 * covers terminal cells or the chat's Copy buttons and tool rows, which run to the pane's edge.
 */
function ShowDockButton({ dev3, taskId, buttonRef, drawer, panels }: { dev3: boolean; taskId: string; buttonRef: React.RefObject<HTMLButtonElement | null>; drawer: boolean; panels: readonly TaskPanelDef[] }) {
	const t = useT();
	const keys = useToggleKeys();
	const left = useTaskDockSide() === "left";
	const { waiting, news } = useBadgeTotal(taskId, panels);
	const stateful = usePanelStatuses(taskId, panels);
	// An agent brought a panel to the front of the closed drawer: a diamond says so, the drawer stays shut.
	const unseen = useSyncExternalStore(subscribeTaskDocks, () => drawer && isTaskDockDrawerUnseen(taskId));
	const name = [unseen ? t("taskDock.showUnseen") : t("taskDock.show"), ...stateful.map((def) => def.status!.label(t, def.status!.get(taskId)!)), waiting > 0 && t.plural("taskDock.showWaiting", waiting), news].filter(Boolean).join(", ");
	return (
		<div data-testid="task-dock-rail" className={`flex w-9 flex-shrink-0 flex-col items-center border-edge pt-1.5 ${left ? "border-r" : "border-l"}`} style={left ? { order: -1 } : undefined}>
			<button
				ref={buttonRef}
				type="button"
				onClick={() => setTaskDockShown(taskId, true, { moveFocus: true })}
				aria-label={name}
				aria-expanded={drawer ? false : undefined}
				title={withKeys(t("taskDock.show"), keys)}
				data-testid="task-dock-show"
				{...{ [DOCK_REGION_ATTR]: "" }}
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
		</div>
	);
}

function AddPanel({ dev3, taskId, panels }: { dev3: boolean; taskId: string; panels: readonly SlotEntry<TaskPanelDef>[] }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	return (
		<div data-dock-nodrag="" className="relative flex-shrink-0">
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
				{dev3 ? <HarnessIcon name="square-plus" className="size-4" /> : <PlusGlyph />}
			</button>
			{open && (
				<PanelMenu
					items={panels}
					triggerRef={triggerRef}
					onDismiss={() => setOpen(false)}
					onPick={(id) => {
						openTaskPanel(taskId, id, { reveal: true, remember: !panels.find((panel) => panel.def.id === id)?.def.foldable });
						requestTaskDockTabFocus(taskId, id);
					}}
				/>
			)}
		</div>
	);
}

function MoreTabs({ dev3, taskId, tabs }: { dev3: boolean; taskId: string; tabs: readonly SlotEntry<TaskPanelDef>[] }) {
	const t = useT();
	const [open, setOpen] = useState(false);
	const triggerRef = useRef<HTMLButtonElement>(null);
	return (
		<div data-dock-nodrag="" className="relative flex-shrink-0">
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
				{dev3 ? <HarnessIcon name="chevrons-right" className="size-4" /> : <OverflowDotsIcon className="h-4 w-4" />}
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
		<div ref={menuRef} role="menu" onKeyDown={onKeyDown} className="absolute right-0 top-full z-50 mt-1 min-w-44 rounded-xl border border-edge glass-float py-1 shadow-2xl">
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
