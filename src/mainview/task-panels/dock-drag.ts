import { useEffect, useRef, useState } from "react";
import { taskPanelSide, type TaskDockSide } from "./dock-layout";

/** A press that travels further than this is a drag, not a click. */
const DRAG_THRESHOLD = 8;
/** How far above or below a strip the pointer still counts as over it. */
const STRIP_SLACK = 12;

/** Holds the page's cursor and stops text selection for a pointer drag; returns the release. */
export function holdCursor(cursor: string): () => void {
	const { cursor: previousCursor, userSelect: previousUserSelect } = document.body.style;
	document.body.style.cursor = cursor;
	document.body.style.userSelect = "none";
	return () => {
		document.body.style.cursor = previousCursor;
		document.body.style.userSelect = previousUserSelect;
	};
}

/** What a release would do: move the whole panel, move one tab across the chat, or put it beside another tab. */
export type DockDragTarget =
	| { kind: "panel"; side: TaskDockSide }
	| { kind: "across"; side: TaskDockSide }
	| { kind: "reorder"; side: TaskDockSide; targetId: string; after: boolean; line: { left: number; top: number; height: number } };

export interface DockDragState {
	/** The dragged tab, `null` while the whole panel is dragged. */
	tabId: string | null;
	target: DockDragTarget | null;
	x: number;
	y: number;
}

export interface DockDragOptions {
	/** Both sides of the chat fit, so one tab can cross it. */
	canCross: boolean;
	/** The whole panel can be dragged: it is not one panel holding the tabs of both sides. */
	canMoveSide: boolean;
	/** One panel holds the tabs of both sides: a tab reorders only among those of its own. */
	merged: boolean;
	onDrop: (tabId: string | null, target: DockDragTarget) => void;
}

/**
 * Drags in the tab strip with a mouse or pen: a press on an arrangeable tab drags that tab, on the blank
 * part the whole panel, on any other tab nothing. Elements marked `data-dock-nodrag` never drag.
 */
export function useDockDrag(columnRef: React.RefObject<HTMLElement | null>, options: DockDragOptions) {
	const [drag, setDrag] = useState<DockDragState | null>(null);
	const stopRef = useRef<((commit: boolean) => void) | null>(null);
	const dragged = useRef(false);
	const latest = useRef(options);
	latest.current = options;

	useEffect(() => () => stopRef.current?.(false), []);

	function reorderAt(strip: HTMLElement, tabId: string, x: number): DockDragTarget | null {
		const { merged, canCross } = latest.current;
		const own = taskPanelSide(tabId);
		const side = merged ? own : (strip.getAttribute("data-dock-strip") as TaskDockSide);
		const others = Array.from(strip.querySelectorAll<HTMLElement>("[data-dock-tab]")).filter((tab) => {
			const id = tab.getAttribute("data-dock-tab")!;
			return id !== tabId && (!merged || taskPanelSide(id) === own);
		});
		if (others.length === 0) return canCross && side !== own ? { kind: "across", side } : null;
		const before = others.find((tab) => {
			const rect = tab.getBoundingClientRect();
			return x < rect.left + rect.width / 2;
		});
		const beside = before ?? others[others.length - 1];
		const rect = beside.getBoundingClientRect();
		return { kind: "reorder", side, targetId: beside.getAttribute("data-dock-tab")!, after: !before, line: { left: (before ? rect.left : rect.right) - 1, top: rect.top, height: rect.height } };
	}

	function targetAt(tabId: string | null, x: number, y: number): DockDragTarget | null {
		const pane = columnRef.current?.parentElement;
		if (!pane) return null;
		const bounds = pane.getBoundingClientRect();
		const half: TaskDockSide = x < bounds.left + bounds.width / 2 ? "left" : "right";
		if (tabId === null) return { kind: "panel", side: half };
		for (const strip of pane.querySelectorAll<HTMLElement>("[data-dock-strip]")) {
			const rect = strip.getBoundingClientRect();
			if (x >= rect.left && x <= rect.right && y >= rect.top - STRIP_SLACK && y <= rect.bottom + STRIP_SLACK) return reorderAt(strip, tabId, x);
		}
		return latest.current.canCross && half !== taskPanelSide(tabId) ? { kind: "across", side: half } : null;
	}

	function onPointerDown(event: React.PointerEvent<HTMLElement>) {
		dragged.current = false;
		if (stopRef.current || event.button !== 0 || event.pointerType === "touch") return;
		const origin = event.target as Element;
		if (origin.closest("[data-dock-nodrag]")) return;
		const tabId = origin.closest("[data-dock-tab]")?.getAttribute("data-dock-tab") ?? null;
		// `presentation` wraps a tab.
		if (tabId === null && (origin.closest('[role="presentation"]') || !latest.current.canMoveSide)) return;
		const strip = event.currentTarget;
		const { pointerId, clientX: startX, clientY: startY } = event;
		let release: (() => void) | null = null;
		let target: DockDragTarget | null = null;
		const move = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return;
			if (!release) {
				if (Math.hypot(e.clientX - startX, e.clientY - startY) <= DRAG_THRESHOLD) return;
				release = holdCursor("grabbing");
				dragged.current = true;
				strip.setPointerCapture?.(pointerId);
			}
			target = targetAt(tabId, e.clientX, e.clientY);
			setDrag({ tabId, target, x: e.clientX, y: e.clientY });
		};
		const up = (e: PointerEvent) => {
			if (e.pointerId === pointerId) stop(true);
		};
		const cancel = () => stop(false);
		const hide = () => {
			if (document.visibilityState === "hidden") stop(false);
		};
		// Capture phase, and swallowed: Escape ends the drag without also closing a drawer.
		const key = (e: KeyboardEvent) => {
			if (e.key !== "Escape" || !release) return;
			e.preventDefault();
			e.stopPropagation();
			stop(false);
		};
		const stop = (commit: boolean) => {
			stopRef.current = null;
			window.removeEventListener("pointermove", move, true);
			window.removeEventListener("pointerup", up, true);
			window.removeEventListener("pointercancel", cancel, true);
			window.removeEventListener("keydown", key, true);
			window.removeEventListener("blur", cancel);
			document.removeEventListener("visibilitychange", hide);
			if (!release) return;
			release();
			if (strip.hasPointerCapture?.(pointerId)) strip.releasePointerCapture(pointerId);
			setDrag(null);
			if (commit && target) latest.current.onDrop(tabId, target);
		};
		stopRef.current = stop;
		window.addEventListener("pointermove", move, true);
		window.addEventListener("pointerup", up, true);
		window.addEventListener("pointercancel", cancel, true);
		window.addEventListener("keydown", key, true);
		window.addEventListener("blur", cancel);
		document.addEventListener("visibilitychange", hide);
	}

	/** The click a drag leaves behind never picks the tab under it. A keyboard click (`detail` 0) passes. */
	function onClickCapture(event: React.MouseEvent) {
		if (!dragged.current || event.detail === 0) return;
		event.preventDefault();
		event.stopPropagation();
	}

	return { drag, strip: { onPointerDown, onClickCapture } };
}
