import { useLayoutEffect, useRef, type RefObject } from "react";

export interface RevealGeometry {
	/** Scroll container's viewport edges, in client coordinates. */
	containerTop: number;
	containerBottom: number;
	/** Selected row's edges, in client coordinates. */
	rowTop: number;
	rowBottom: number;
	/** Sticky tier header covering the container's top edge. */
	headerHeight: number;
	scrollTop: number;
}

/**
 * Smallest scrollTop that brings the row fully into view, or null when it
 * already is. Above the fold the row clears the sticky tier header; below it
 * the row's bottom meets the container's. A row taller than the viewport is
 * aligned to its top — the title lives there.
 */
export function computeRevealScrollTop(g: RevealGeometry): number | null {
	const visibleTop = g.containerTop + g.headerHeight;
	if (g.rowTop < visibleTop) return g.scrollTop - (visibleTop - g.rowTop);
	if (g.rowBottom > g.containerBottom) {
		const delta = Math.min(g.rowBottom - g.containerBottom, g.rowTop - visibleTop);
		return delta > 0 ? g.scrollTop + delta : null;
	}
	return null;
}

/** An unfinished reveal keeps trying for ~60 frames (1s), then gives up. */
export const RETRY_FRAMES = 60;

/** The user's own hands on the list — these call the whole reveal off. */
const TAKEOVER_EVENTS = ["wheel", "touchstart", "pointerdown", "keydown"] as const;

export function measure(container: HTMLElement, selectedTaskId: string): RevealGeometry | null {
	const row = container.querySelector(`[data-task-id="${selectedTaskId}"]`);
	if (!row) return null;
	const containerRect = container.getBoundingClientRect();
	const rowRect = row.getBoundingClientRect();
	const header = row.closest("[data-sidebar-tier]")?.querySelector("[data-sidebar-tier-header]");
	return {
		containerTop: containerRect.top,
		containerBottom: containerRect.bottom,
		rowTop: rowRect.top,
		rowBottom: rowRect.bottom,
		headerHeight: header ? header.getBoundingClientRect().height : 0,
		scrollTop: container.scrollTop,
	};
}

/** Lists a temporary reveal holds (useRevealRowWhile), and what runs when the last hold ends. */
const holds = new WeakMap<HTMLElement, number>();
const releaseListeners = new WeakMap<HTMLElement, Set<() => void>>();

function isHeld(container: HTMLElement): boolean {
	return (holds.get(container) ?? 0) > 0;
}

/**
 * Marks the list's scroll as borrowed: the selected row's reveal waits and its
 * scroll tracker ignores the moves. Call the result after restoring the scroll.
 */
export function holdSelectedRowReveal(container: HTMLElement): () => void {
	holds.set(container, (holds.get(container) ?? 0) + 1);
	let released = false;
	return () => {
		if (released) return;
		released = true;
		const left = (holds.get(container) ?? 1) - 1;
		if (left > 0) {
			holds.set(container, left);
			return;
		}
		holds.delete(container);
		for (const listener of [...(releaseListeners.get(container) ?? [])]) listener();
	};
}

/**
 * Scrolls the sidebar just enough to reveal the selected row again after a
 * status change reorders the list. It moves the container's own scrollTop —
 * never `scrollIntoView`, which would also scroll the page and the terminal —
 * and never touches focus.
 *
 * Two gates keep it out of the user's way: it runs only when `positionKey`
 * changes, so background task updates leave the scroll alone, and a row the
 * user had already scrolled away from stays where it is. Picking another task
 * always reveals it, wherever the list happens to sit.
 */
export function useRevealSelectedRow(
	containerRef: RefObject<HTMLElement | null>,
	selectedTaskId: string | null,
	positionKey: string | null,
) {
	// Whether the selected row was on screen before this update — the difference
	// between "it flew out from under the user" and "the user scrolled away".
	const wasVisibleRef = useRef(true);
	const lastSelectedRef = useRef<string | null>(null);
	const retryRef = useRef<number | null>(null);
	const stopRef = useRef<(byUser?: boolean) => void>(() => {});
	// A move that landed while the list was held: replayed on release. `force` = a new pick.
	const deferredRef = useRef<{ force: boolean } | null>(null);

	// One pass is not enough: the rest of the list is often still laying out, so
	// the browser clamps the scroll short and then shifts the row again. Follow it
	// frame by frame until it is fully in view — and drop everything the moment
	// the user touches the list themselves.
	function startReveal(container: HTMLElement, taskId: string) {
		stopRef.current();
		let framesLeft = RETRY_FRAMES;
		const onTakeover = () => stop(true);
		const stop = (byUser = false) => {
			if (retryRef.current !== null) cancelAnimationFrame(retryRef.current);
			retryRef.current = null;
			stopRef.current = () => {};
			for (const event of TAKEOVER_EVENTS) container.removeEventListener(event, onTakeover);
			// Our own scrolling fires scroll events mid-flight, so the tracker
			// below may have recorded a half-scrolled frame. Only the user's own
			// takeover decides that the row was left behind on purpose.
			const g = byUser ? measure(container, taskId) : null;
			wasVisibleRef.current = g ? computeRevealScrollTop(g) === null : true;
		};
		const step = () => {
			retryRef.current = null;
			if (isHeld(container)) {
				// A temporary reveal took the list mid-flight: finish after it lets go.
				deferredRef.current ??= { force: false };
				stop();
				return;
			}
			const g = measure(container, taskId);
			const target = g ? computeRevealScrollTop(g) : null;
			if (target === null || --framesLeft <= 0) {
				stop();
				return;
			}
			container.scrollTop = target;
			retryRef.current = requestAnimationFrame(step);
		};
		for (const event of TAKEOVER_EVENTS) container.addEventListener(event, onTakeover, { passive: true });
		stopRef.current = stop;
		wasVisibleRef.current = true;
		step();
	}

	useLayoutEffect(() => {
		const container = containerRef.current;
		if (!positionKey || !selectedTaskId || !container) return;
		const cleanup = () => stopRef.current();
		const reselected = lastSelectedRef.current !== selectedTaskId;
		if (isHeld(container)) {
			lastSelectedRef.current = selectedTaskId;
			deferredRef.current = { force: reselected || (deferredRef.current?.force ?? false) };
			return cleanup;
		}
		const geometry = measure(container, selectedTaskId);
		if (!geometry) return cleanup;
		lastSelectedRef.current = selectedTaskId;
		const needed = computeRevealScrollTop(geometry);
		const allowed = reselected || wasVisibleRef.current;
		if (needed !== null && allowed) startReveal(container, selectedTaskId);
		else wasVisibleRef.current = needed === null;
		return cleanup;
		// containerRef is a stable ref; the position key is the only trigger.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [positionKey]);

	// Manual scrolling is what tells us the user left the selected row behind;
	// a held list's scroll is not the user's. On release, replay a deferred move.
	// Layout phase: a listener for a new selection is in place before any pending release frame runs.
	useLayoutEffect(() => {
		const container = containerRef.current;
		if (!container) return;
		function onScroll() {
			if (!container || !selectedTaskId || isHeld(container)) return;
			const geometry = measure(container, selectedTaskId);
			if (geometry) wasVisibleRef.current = computeRevealScrollTop(geometry) === null;
		}
		function onRelease() {
			const deferred = deferredRef.current;
			deferredRef.current = null;
			if (!container || !selectedTaskId || !deferred) return;
			const geometry = measure(container, selectedTaskId);
			if (!geometry) return;
			const needed = computeRevealScrollTop(geometry);
			if (needed !== null && (deferred.force || wasVisibleRef.current)) startReveal(container, selectedTaskId);
			else wasVisibleRef.current = needed === null;
		}
		let listeners = releaseListeners.get(container);
		if (!listeners) releaseListeners.set(container, listeners = new Set());
		listeners.add(onRelease);
		container.addEventListener("scroll", onScroll, { passive: true });
		return () => {
			listeners.delete(onRelease);
			container.removeEventListener("scroll", onScroll);
		};
		// startReveal only reads refs.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [containerRef, selectedTaskId]);
}
