import { useEffect, useRef, useState } from "react";
import { acrossOf, outerOf, sideOf, taskPanelSlot, type DockSlot, type TaskDockSide } from "./dock-layout";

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

/** A rectangle relative to the workspace pane. */
export interface DockDropBox {
	left: number;
	top: number;
	width: number;
	height: number;
}

/** What a release would do: move the whole panel, or move one tab into a column, beside another tab or across the chat. */
export type DockDragTarget =
	/** `box`: the columns the tabs land in, or the panel's own on its side; none when nothing is drawn there. */
	| { kind: "panel"; side: TaskDockSide; box?: DockDropBox }
	| { kind: "across"; side: TaskDockSide }
	| { kind: "join"; slot: DockSlot; box: DockDropBox }
	| { kind: "split"; outer: boolean; box: DockDropBox }
	| { kind: "reorder"; slot: DockSlot; targetId: string; after: boolean; line: { left: number; top: number; height: number } };

export interface DockDragState {
	/** The dragged tab, `null` while the whole panel is dragged. */
	tabId: string | null;
	target: DockDragTarget | null;
	x: number;
	y: number;
}

export interface DockDragOptions {
	/** The column the drag starts in. */
	slot: DockSlot;
	/** The slots of its side whose tabs go along when the whole panel moves. */
	moves: readonly DockSlot[];
	/** The slot across the chat; null when a tab cannot cross, so the other side is out of reach. */
	across: DockSlot | null;
	canSplit: "yes" | "narrow" | null;
	onDrop: (tabId: string | null, target: DockDragTarget) => void;
}

function over(rect: DOMRect, x: number, y: number, slack = 0): boolean {
	return x >= rect.left && x <= rect.right && y >= rect.top - slack && y <= rect.bottom + slack;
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

	const reachable = (column: DockSlot) => !!latest.current.across || sideOf(column) === sideOf(latest.current.slot);

	function boxIn(rect: { left: number; top: number; width: number; height: number }, bounds: DOMRect): DockDropBox {
		return { left: rect.left - bounds.left, top: rect.top - bounds.top, width: rect.width, height: rect.height };
	}

	function join(column: Element, bounds: DOMRect): DockDragTarget {
		return { kind: "join", slot: column.getAttribute("data-dock-home") as DockSlot, box: boxIn(column.getBoundingClientRect(), bounds) };
	}

	/** The outer or the inner third of the tab's own column: the half it would take for a column of its own. */
	function splitAt(column: Element, x: number, bounds: DOMRect): DockDragTarget | null {
		const rect = column.getBoundingClientRect();
		const atLeft = x < rect.left + rect.width / 3;
		if (!atLeft && x <= rect.right - rect.width / 3) return null;
		const half = rect.width / 2;
		const box = boxIn({ left: atLeft ? rect.left : rect.left + half, top: rect.top, width: half, height: rect.height }, bounds);
		return { kind: "split", outer: atLeft === (sideOf(latest.current.slot) === "left"), box };
	}

	function reorderAt(pane: Element, strip: HTMLElement, tabId: string, x: number): DockDragTarget | null {
		const column = strip.getAttribute("data-dock-strip") as DockSlot;
		if (!reachable(column)) return null;
		const own = column === latest.current.slot;
		const slot = own ? taskPanelSlot(tabId) : (strip.getAttribute("data-dock-home") as DockSlot);
		const others = Array.from(strip.querySelectorAll<HTMLElement>("[data-dock-tab]")).filter((tab) => {
			const id = tab.getAttribute("data-dock-tab")!;
			return id !== tabId && taskPanelSlot(id) === slot;
		});
		if (others.length === 0) return own ? null : join(strip.closest("[data-dock-column]")!, pane.getBoundingClientRect());
		const before = others.find((tab) => {
			const rect = tab.getBoundingClientRect();
			return x < rect.left + rect.width / 2;
		});
		const beside = before ?? others[others.length - 1];
		const rect = beside.getBoundingClientRect();
		return { kind: "reorder", slot, targetId: beside.getAttribute("data-dock-tab")!, after: !before, line: { left: (before ? rect.left : rect.right) - 1, top: rect.top, height: rect.height } };
	}

	function targetAt(tabId: string | null, x: number, y: number): DockDragTarget | null {
		const pane = columnRef.current?.parentElement;
		if (!pane) return null;
		const bounds = pane.getBoundingClientRect();
		const half: TaskDockSide = x < bounds.left + bounds.width / 2 ? "left" : "right";
		if (tabId === null) {
			const { slot: own, moves } = latest.current;
			const landing = half === sideOf(own) ? [columnRef.current!.getBoundingClientRect()] : moves.flatMap((slot) => Array.from(pane.querySelectorAll(`[data-dock-column][data-dock-home="${acrossOf(slot)}"]`), (column) => column.getBoundingClientRect()));
			if (landing.length === 0) return { kind: "panel", side: half };
			const left = Math.min(...landing.map((rect) => rect.left));
			const width = Math.max(...landing.map((rect) => rect.right)) - left;
			return { kind: "panel", side: half, box: boxIn({ left, top: landing[0].top, width, height: landing[0].height }, bounds) };
		}
		for (const strip of pane.querySelectorAll<HTMLElement>("[data-dock-strip]")) {
			if (over(strip.getBoundingClientRect(), x, y, STRIP_SLACK)) return reorderAt(pane, strip, tabId, x);
		}
		const { slot: own, across, canSplit } = latest.current;
		const columns = Array.from(pane.querySelectorAll("[data-dock-column]"));
		const columnAt = (slot: DockSlot) => columns.find((column) => column.getAttribute("data-dock-column") === slot);
		const at = columns.find((column) => over(column.getBoundingClientRect(), x, y));
		if (at) {
			const slot = at.getAttribute("data-dock-column") as DockSlot;
			if (slot === own) return canSplit === "yes" ? splitAt(at, x, bounds) : null;
			return reachable(slot) ? join(at, bounds) : null;
		}
		// The chat: its other half takes the tab across.
		if (!across || half === sideOf(own)) return null;
		const there = columnAt(half) ?? columnAt(outerOf(half));
		return there ? join(there, bounds) : { kind: "across", side: half };
	}

	function onPointerDown(event: React.PointerEvent<HTMLElement>) {
		dragged.current = false;
		if (stopRef.current || event.button !== 0 || event.pointerType === "touch") return;
		const origin = event.target as Element;
		if (origin.closest("[data-dock-nodrag]")) return;
		const tabId = origin.closest("[data-dock-tab]")?.getAttribute("data-dock-tab") ?? null;
		// `presentation` wraps a tab.
		if (tabId === null && origin.closest('[role="presentation"]')) return;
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
