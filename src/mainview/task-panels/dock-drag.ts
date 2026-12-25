import { useEffect, useRef, useState } from "react";
import { setTaskDockSide, type TaskDockSide } from "./dock-store";

/** A press that travels further than this is a drag, not a click. */
const DRAG_THRESHOLD = 8;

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

/**
 * Moves the dock to the other side by dragging its tab strip with a mouse or pen. `over` is the side a
 * release would give it, `null` while nothing is dragged. Elements marked `data-dock-nodrag` never drag.
 */
export function useDockDrag(columnRef: React.RefObject<HTMLElement | null>, side: TaskDockSide) {
	const [over, setOver] = useState<TaskDockSide | null>(null);
	const stopRef = useRef<((commit: boolean) => void) | null>(null);
	const dragged = useRef(false);

	useEffect(() => () => stopRef.current?.(false), []);

	function onPointerDown(event: React.PointerEvent<HTMLElement>) {
		dragged.current = false;
		if (stopRef.current || event.button !== 0 || event.pointerType === "touch") return;
		if ((event.target as Element).closest("[data-dock-nodrag]")) return;
		const strip = event.currentTarget;
		const { pointerId, clientX: startX, clientY: startY } = event;
		let release: (() => void) | null = null;
		let target = side;
		const move = (e: PointerEvent) => {
			if (e.pointerId !== pointerId) return;
			if (!release) {
				if (Math.hypot(e.clientX - startX, e.clientY - startY) <= DRAG_THRESHOLD) return;
				release = holdCursor("grabbing");
				dragged.current = true;
				strip.setPointerCapture?.(pointerId);
			}
			const pane = columnRef.current?.parentElement?.getBoundingClientRect();
			if (pane) target = e.clientX < pane.left + pane.width / 2 ? "left" : "right";
			setOver(target);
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
			setOver(null);
			if (commit) setTaskDockSide(target);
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

	return { over, strip: { onPointerDown, onClickCapture } };
}
