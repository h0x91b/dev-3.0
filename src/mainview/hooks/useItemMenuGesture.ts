import { useEffect, useRef } from "react";
import { contextMenuPosition } from "./useHideContextMenu";

/** Shift+F10 or the Menu key: opened by hand, as macOS/WKWebView turns neither into `contextmenu`. */
export function isMenuKey(e: React.KeyboardEvent): boolean {
	return e.key === "ContextMenu" || (e.key === "F10" && e.shiftKey && !e.metaKey && !e.ctrlKey && !e.altKey);
}

export function belowElement(element: Element): { top: number; left: number } {
	const rect = element.getBoundingClientRect();
	return { top: rect.bottom + 4, left: rect.left };
}

const LONG_PRESS_MS = 550;
const LONG_PRESS_SLOP = 10;

/**
 * Opens a context menu on right-click, on Shift+F10 / the Menu key and on a touch
 * long-press, the touch path where there is no right click. A long press swallows the
 * click that ends it. `target` is what the gesture started on.
 */
export function useItemMenuGesture(open: (at: { top: number; left: number }, returnFocus: HTMLElement | null, target: Element) => void) {
	const press = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
	// The long press fires after later renders, which may have changed what the menu acts on.
	const latest = useRef(open);
	latest.current = open;
	const cancel = () => {
		if (press.current) clearTimeout(press.current.timer);
		press.current = null;
	};
	useEffect(() => cancel, []);
	return {
		onContextMenu(e: React.MouseEvent) {
			e.preventDefault();
			e.stopPropagation();
			cancel();
			const focused = document.activeElement instanceof HTMLElement ? document.activeElement : null;
			open(contextMenuPosition(e), focused, e.target as Element);
		},
		onKeyDown(e: React.KeyboardEvent) {
			if (!isMenuKey(e) || !(e.target instanceof HTMLElement)) return;
			e.preventDefault();
			e.stopPropagation();
			cancel();
			open(belowElement(e.target), e.target, e.target);
		},
		onPointerDown(e: React.PointerEvent) {
			if (e.pointerType !== "touch") return;
			cancel();
			const { clientX: x, clientY: y } = e;
			const origin = e.target as Element;
			const target = origin.closest<HTMLElement>("button, [tabindex]");
			press.current = {
				x,
				y,
				timer: setTimeout(() => {
					press.current = null;
					swallowLiftClick();
					latest.current({ top: y, left: x }, target, origin);
				}, LONG_PRESS_MS),
			};
		},
		onPointerMove(e: React.PointerEvent) {
			if (press.current && Math.hypot(e.clientX - press.current.x, e.clientY - press.current.y) > LONG_PRESS_SLOP) cancel();
		},
		onPointerUp: cancel,
		onPointerCancel: cancel,
	};
}

/**
 * The click a browser synthesizes when the finger lifts after a long press lands wherever
 * the menu now is: its backdrop or a row. Swallow that one click, document-wide; the next
 * touch clears the trap when the browser sent none.
 */
function swallowLiftClick(): void {
	const swallow = (e: MouseEvent) => {
		e.preventDefault();
		e.stopPropagation();
		release();
	};
	const release = () => {
		document.removeEventListener("click", swallow, true);
		document.removeEventListener("pointerdown", release, true);
	};
	document.addEventListener("click", swallow, true);
	document.addEventListener("pointerdown", release, true);
}
