import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n";
import { isOuter, reorderTab, sideOf, taskPanelSlot } from "./dock-layout";
import { holdCursor, useDockDrag, type DockDragTarget } from "./dock-drag";
import { clearTaskDockFocus, columnOf, DOCK_BODY_ATTR, DOCK_COLUMN_ATTR, DOCK_REGION_ATTR, moveTaskTab, peekTaskDockFocus, setTaskDockDrawerOpen, splitTaskTab, tabDomId, takeTaskDockDrawerReturn } from "./dock-store";
import { MIN_WIDTH } from "./dock-widths";
import { arrangeableIds, movableRow, moveDockColumn, type DockMenuScope } from "./dock-menu";
import { COLUMN_ORDER, DockRail, DockTabs } from "./DockTabs";
import { panelTitle } from "./registry";

/** Closer to the window's right edge the dragged tab's chip stands left of the pointer. */
const DRAG_CHIP_ROOM = 160;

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

interface DockColumnProps {
	dev3: boolean;
	/** The column, its tabs and front tab, and what its menu may do. */
	scope: DockMenuScope;
	/** False: the user hid it, so it draws its Show rail. */
	shown: boolean;
	drawer: boolean;
	/** Another column is drawn, so Hide and Show act on this one alone. */
	hasOthers: boolean;
	showStrip: boolean;
	width: number;
	/** What lies between the column and the pane's edge. */
	edge: number;
	/** The widest the user can drag it in a pane `paneWidth` px wide. */
	maxWidth: (paneWidth: number) => number;
	/** A width the user chose with the handle; `null` gives the standard one back. */
	onResize: (width: number | null) => void;
	/** The width a tab's panel would get across the chat, for the drop zone. */
	acrossWidth: (panelId: string) => number;
	onBody: (element: HTMLDivElement | null) => void;
}

/**
 * One column of the task dock: drag/keyboard-resizable (moved with CSS `order`, so nothing remounts),
 * with a tab strip over one body element, or its Show rail while it is hidden.
 */
export function DockColumn({ dev3, scope, shown, drawer, hasOthers, showStrip, width, edge, maxWidth, onResize, acrossWidth, onBody }: DockColumnProps) {
	const t = useT();
	const { taskId, slot, row, front } = scope;
	const side = sideOf(slot);
	const left = side === "left";
	const [resizing, setResizing] = useState(false);
	const columnRef = useRef<HTMLDivElement>(null);
	const ghostRef = useRef<HTMLDivElement>(null);
	const sessionRef = useRef<ResizeSession | null>(null);

	function drop(tabId: string | null, target: DockDragTarget) {
		if (target.kind === "panel") {
			if (target.side !== side) moveDockColumn(scope);
			return;
		}
		if (!tabId) return;
		const ids = row.map((tab) => tab.def.id);
		if (target.kind === "split") splitTaskTab(taskId, tabId, target.outer, movableRow(row));
		else if (target.kind === "across") moveTaskTab(taskId, tabId, scope.across ?? target.side, ids);
		else {
			if (target.slot !== taskPanelSlot(tabId)) moveTaskTab(taskId, tabId, target.slot, ids);
			if (target.kind === "reorder") reorderTab(arrangeableIds(scope.entries), tabId, target.targetId, target.after);
		}
	}
	const moves = [...new Set(row.map((tab) => taskPanelSlot(tab.def.id)))].filter((each) => sideOf(each) === side);
	const { drag, strip: dragProps } = useDockDrag(columnRef, { slot, moves, across: scope.across, canSplit: scope.canSplit, onDrop: drop });

	const clampWidth = useCallback((next: number) => {
		const total = columnRef.current?.parentElement?.clientWidth || window.innerWidth;
		return Math.min(maxWidth(total), Math.max(MIN_WIDTH, next));
	}, [maxWidth]);

	const finishResize = useCallback((releaseCapture: boolean) => {
		const session = sessionRef.current;
		if (!session) return;
		sessionRef.current = null;
		if (session.rafId !== null) cancelAnimationFrame(session.rafId);
		if (session.moved) onResize(session.lastWidth);
		setResizing(false);
		session.release();
		if (releaseCapture && session.target.hasPointerCapture(session.pointerId)) {
			session.target.releasePointerCapture(session.pointerId);
		}
	}, [onResize]);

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
			release: holdCursor("col-resize"),
			rafId: null,
		};
		setResizing(true);
	}, [width]);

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
			if (ghostRef.current) ghostRef.current.style[side] = `${session.lastWidth + edge}px`;
		});
	}, [clampWidth, edge, left, side]);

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

	// A hide or show moves focus only when the dock had it (or its own button asked): to the active
	// tab after a show, to a tab the menu just opened or moved. The rail takes it after a hide.
	useLayoutEffect(() => {
		const want = peekTaskDockFocus();
		if (want?.target !== "tab" || want.taskId !== taskId || !shown) return;
		if (want.panelId ? !row.some((tab) => tab.def.id === want.panelId) : want.slot && columnOf(taskId, want.slot) !== slot) return;
		clearTaskDockFocus();
		const id = want.panelId ?? front;
		const tab = id ? document.getElementById(tabDomId(taskId, id)) : null;
		(tab ?? columnRef.current?.querySelector<HTMLElement>('[data-testid="task-dock-hide"]'))?.focus();
	});

	// A drawer closes on Escape inside it, and once the user works outside it (a click or focus in the chat).
	useEffect(() => {
		if (!drawer || !shown) return;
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
	}, [drawer, shown, taskId]);

	if (!shown) return <DockRail dev3={dev3} taskId={taskId} slot={slot} slots={scope.slots} hasOthers={hasOthers} drawer={drawer} panels={row.map((tab) => tab.def)} />;

	const tabPanelId = `task-dock-panel-${taskId}-${slot}`;
	const strip = showStrip && <DockTabs dev3={dev3} scope={scope} hasOthers={hasOthers} tabPanelId={tabPanelId} dragProps={dragProps} draggedId={drag?.tabId ?? null} />;
	// What a release would cover: a column or half of one, else a band along a side of the pane.
	const target = drag?.target;
	let zone: { side: string; style: React.CSSProperties } | null = null;
	if (target?.kind === "join") zone = { side: sideOf(target.slot), style: target.box };
	else if (target?.kind === "split") zone = { side, style: target.box };
	else if (target?.kind === "panel" && target.box) zone = { side: target.side, style: target.box };
	else if (target?.kind === "panel" || target?.kind === "across") {
		const zoneWidth = target.kind === "across" && drag?.tabId ? acrossWidth(drag.tabId) : columnRef.current?.offsetWidth || width;
		zone = { side: target.side, style: { top: 0, bottom: 0, width: zoneWidth, [target.side]: 0 } };
	}
	const draggedTab = drag?.tabId ? row.find((tab) => tab.def.id === drag.tabId) : undefined;
	const dragShield = drag && (
		<div data-testid="task-dock-drag-shield" aria-hidden="true" className="absolute inset-0 z-[60] cursor-grabbing">
			{zone && (
				<div data-testid="task-dock-drag-preview" data-side={zone.side} className="absolute flex items-center justify-center bg-accent/10 p-3 text-center ring-2 ring-inset ring-accent/60" style={zone.style}>
					{target?.kind === "split" && <span className="rounded-md bg-elevated px-2.5 py-1 text-xs font-medium text-fg shadow-lg">{t(target.outer === left ? "taskDock.splitLeft" : "taskDock.splitRight")}</span>}
				</div>
			)}
		</div>
	);
	// Portaled: a glass column would clip and offset fixed children.
	const dragMarks = draggedTab && drag && createPortal(
		<div aria-hidden="true" className="pointer-events-none">
			{drag.target?.kind === "reorder" && <div data-testid="task-dock-drop-line" className="fixed z-[10002] w-[2px] bg-accent" style={drag.target.line} />}
			<div data-testid="task-dock-drag-chip" className="fixed z-[10002] rounded-md border border-edge glass-float px-2.5 py-1 text-xs font-medium text-fg shadow-lg" style={{ top: drag.y + 12, ...(drag.x > window.innerWidth - DRAG_CHIP_ROOM ? { right: window.innerWidth - drag.x + 12 } : { left: drag.x + 12 }) }}>
				{panelTitle(draggedTab.def, t)}
			</div>
		</div>,
		document.body,
	);
	const bodyElement = (
		<div
			ref={onBody}
			data-testid="task-dock-body"
			{...{ [DOCK_BODY_ATTR]: taskId, [DOCK_COLUMN_ATTR]: slot }}
			role={showStrip ? "tabpanel" : undefined}
			id={showStrip ? tabPanelId : undefined}
			aria-labelledby={showStrip && front ? tabDomId(taskId, front) : undefined}
			className="min-h-0 flex-1 flex flex-col"
		/>
	);
	const regionProps = { [DOCK_REGION_ATTR]: slot };
	const columnProps = { ...regionProps, "data-dock-column": slot, "data-dock-home": scope.home };
	if (drawer) {
		return (
			<>
				{dragShield}
				{dragMarks}
				<div
					ref={columnRef}
					data-testid="task-dock"
					data-drawer=""
					role="complementary"
					aria-label={t("taskDock.tabs")}
					{...columnProps}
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
			{dragMarks}
			{resizing && (
				<div data-testid="task-dock-resize-shield" aria-hidden="true" className="absolute inset-0 z-[60] cursor-col-resize">
					<div ref={ghostRef} data-testid="task-dock-resize-ghost" className="absolute top-0 bottom-0 w-[2px] bg-accent" style={{ [side]: width + edge }} />
				</div>
			)}
			<div
				className={`group flex w-[7px] flex-shrink-0 touch-none cursor-col-resize items-center justify-center transition-colors hover:bg-accent/10 focus-visible:bg-accent/10 focus-visible:outline-none ${resizing ? "bg-accent/15" : ""}`}
				// On the chat side of its column.
				style={{ order: COLUMN_ORDER[slot] + (left ? 1 : -1) }}
				onPointerDown={onResizeStart}
				onPointerMove={onResizeMove}
				onPointerUp={() => finishResize(true)}
				onPointerCancel={() => finishResize(true)}
				onLostPointerCapture={() => finishResize(false)}
				onDoubleClick={() => onResize(null)}
				onKeyDown={(event) => {
					if (event.key !== "ArrowLeft" && event.key !== "ArrowRight") return;
					event.preventDefault();
					// An arrow moves the handle that way: away from the dock's edge widens it.
					onResize(clampWidth(width + ((event.key === "ArrowLeft") !== left ? 24 : -24)));
				}}
				role="separator"
				{...regionProps}
				tabIndex={0}
				aria-orientation="vertical"
				aria-label={t(!hasOthers ? "taskDock.resize" : isOuter(slot) ? (left ? "taskDock.resizeLeftOuter" : "taskDock.resizeRightOuter") : left ? "taskDock.resizeLeft" : "taskDock.resizeRight")}
				aria-valuemin={MIN_WIDTH}
				aria-valuemax={Math.round(maxWidth(columnRef.current?.parentElement?.clientWidth || window.innerWidth))}
				aria-valuenow={Math.round(width)}
			>
				<div className={`h-8 w-[3px] rounded-full transition-colors group-hover:bg-accent group-focus-visible:bg-accent ${resizing ? "bg-accent" : "bg-fg-muted/60"}`} />
			</div>
			<div
				ref={columnRef}
				data-testid="task-dock"
				{...columnProps}
				className="min-h-0 min-w-0 flex-shrink-0 overflow-hidden flex flex-col bg-glass-panel"
				style={{ width, order: COLUMN_ORDER[slot] }}
			>
				{strip}
				{bodyElement}
			</div>
		</>
	);
}
