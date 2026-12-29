import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { useT } from "../i18n";
import { reorderTab, taskPanelSide } from "./dock-layout";
import { holdCursor, useDockDrag, type DockDragTarget } from "./dock-drag";
import { clearTaskDockFocus, DOCK_BODY_ATTR, DOCK_REGION_ATTR, DOCK_SIDE_ATTR, moveTaskDockPanel, moveTaskTabAcross, peekTaskDockFocus, setTaskDockDrawerOpen, tabDomId, takeTaskDockDrawerReturn } from "./dock-store";
import { MIN_WIDTH } from "./dock-widths";
import { arrangeableIds, type DockMenuScope } from "./dock-menu";
import { DockRail, DockTabs } from "./DockTabs";
import { panelTitle } from "./registry";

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
	/** The column's tabs, front tab and side, and what its menu may do. */
	scope: DockMenuScope;
	/** False: the user hid it, so it draws its Show rail. */
	shown: boolean;
	drawer: boolean;
	/** One panel holds the tabs of both sides. */
	merged: boolean;
	/** The other side has tabs too, so Hide and Show act on this one alone. */
	hasOtherSide: boolean;
	showStrip: boolean;
	width: number;
	/** The widest the user can drag it in a pane `paneWidth` px wide. */
	maxWidth: (paneWidth: number) => number;
	/** A width the user chose with the handle; `null` gives the standard one back. */
	onResize: (width: number | null) => void;
	/** The width a tab's panel would get on the other side, for the drop zone. */
	acrossWidth: (panelId: string) => number;
	onBody: (element: HTMLDivElement | null) => void;
}

/**
 * One side of the task dock: a drag/keyboard-resizable column (moved with CSS `order`, so nothing
 * remounts) with a tab strip over one body element, or that side's Show rail while it is hidden.
 */
export function DockColumn({ dev3, scope, shown, drawer, merged, hasOtherSide, showStrip, width, maxWidth, onResize, acrossWidth, onBody }: DockColumnProps) {
	const t = useT();
	const { taskId, side, row, front, entries } = scope;
	const left = side === "left";
	const [resizing, setResizing] = useState(false);
	const columnRef = useRef<HTMLDivElement>(null);
	const ghostRef = useRef<HTMLDivElement>(null);
	const sessionRef = useRef<ResizeSession | null>(null);

	function drop(tabId: string | null, target: DockDragTarget) {
		if (target.kind === "panel") {
			if (target.side !== side) moveTaskDockPanel(taskId, side, arrangeableIds(entries));
			return;
		}
		if (!tabId) return;
		if (target.side !== taskPanelSide(tabId)) moveTaskTabAcross(taskId, tabId, target.side, row.map((tab) => tab.def.id));
		if (target.kind === "reorder") reorderTab(arrangeableIds(entries), tabId, target.targetId, target.after);
	}
	const { drag, strip: dragProps } = useDockDrag(columnRef, { canCross: scope.canCross, canMoveSide: scope.canMoveSide, merged, onDrop: drop });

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

	// A hide or show moves focus only when the dock had it (or its own button asked): to the active
	// tab after a show, to a tab the menu just opened or moved. The rail takes it after a hide.
	useLayoutEffect(() => {
		const want = peekTaskDockFocus();
		if (want?.target !== "tab" || !shown || (want.taskId && want.taskId !== taskId)) return;
		if (want.panelId ? !row.some((tab) => tab.def.id === want.panelId) : !merged && want.side && want.side !== side) return;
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

	if (!shown) return <DockRail dev3={dev3} taskId={taskId} side={side} merged={merged} hasOtherSide={hasOtherSide} drawer={drawer} panels={row.map((tab) => tab.def)} />;

	const tabPanelId = `task-dock-panel-${taskId}-${side}`;
	const strip = showStrip && <DockTabs dev3={dev3} scope={scope} merged={merged} hasOtherSide={hasOtherSide} tabPanelId={tabPanelId} dragProps={dragProps} draggedId={drag?.tabId ?? null} />;
	const zone = drag?.target && drag.target.kind !== "reorder" ? drag.target : null;
	const zoneWidth = zone?.kind === "across" && drag?.tabId ? acrossWidth(drag.tabId) : columnRef.current?.offsetWidth || width;
	const draggedTab = drag?.tabId ? row.find((tab) => tab.def.id === drag.tabId) : undefined;
	const dragShield = drag && (
		<div data-testid="task-dock-drag-shield" aria-hidden="true" className="absolute inset-0 z-[60] cursor-grabbing">
			{zone && <div data-testid="task-dock-drag-preview" data-side={zone.side} className="absolute top-0 bottom-0 bg-accent/10 ring-2 ring-inset ring-accent/60" style={zone.side === "left" ? { left: 0, width: zoneWidth } : { right: 0, width: zoneWidth }} />}
		</div>
	);
	// Portaled: a glass column would clip and offset fixed children.
	const dragMarks = draggedTab && drag && createPortal(
		<div aria-hidden="true" className="pointer-events-none">
			{drag.target?.kind === "reorder" && <div data-testid="task-dock-drop-line" className="fixed z-[10002] w-[2px] bg-accent" style={drag.target.line} />}
			<div data-testid="task-dock-drag-chip" className="fixed z-[10002] rounded-md border border-edge glass-float px-2.5 py-1 text-xs font-medium text-fg shadow-lg" style={{ left: drag.x + 12, top: drag.y + 12 }}>
				{panelTitle(draggedTab.def, t)}
			</div>
		</div>,
		document.body,
	);
	const bodyElement = (
		<div
			ref={onBody}
			data-testid="task-dock-body"
			{...{ [DOCK_BODY_ATTR]: taskId, [DOCK_SIDE_ATTR]: merged ? "" : side }}
			role={showStrip ? "tabpanel" : undefined}
			id={showStrip ? tabPanelId : undefined}
			aria-labelledby={showStrip && front ? tabDomId(taskId, front) : undefined}
			className="min-h-0 flex-1 flex flex-col"
		/>
	);
	const regionProps = { [DOCK_REGION_ATTR]: merged ? "" : side };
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
					{...regionProps}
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
					<div ref={ghostRef} data-testid="task-dock-resize-ghost" className="absolute top-0 bottom-0 w-[2px] bg-accent" style={left ? { left: width } : { right: width }} />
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
				aria-label={t(!hasOtherSide ? "taskDock.resize" : left ? "taskDock.resizeLeft" : "taskDock.resizeRight")}
				aria-valuemin={MIN_WIDTH}
				aria-valuemax={Math.round(maxWidth(columnRef.current?.parentElement?.clientWidth || window.innerWidth))}
				aria-valuenow={Math.round(width)}
			>
				<div className={`h-8 w-[3px] rounded-full transition-colors group-hover:bg-accent group-focus-visible:bg-accent ${resizing ? "bg-accent" : "bg-fg-muted/60"}`} />
			</div>
			<div
				ref={columnRef}
				data-testid="task-dock"
				{...regionProps}
				className="min-h-0 min-w-0 flex-shrink-0 overflow-hidden flex flex-col bg-glass-panel"
				style={{ width, order: left ? -2 : undefined }}
			>
				{strip}
				{bodyElement}
			</div>
		</>
	);
}
