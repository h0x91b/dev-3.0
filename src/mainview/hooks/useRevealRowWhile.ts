import { useLayoutEffect, useState, type RefObject } from "react";
import { computeRevealScrollTop, holdSelectedRowReveal, measure, RETRY_FRAMES } from "./useRevealSelectedRow";

/** True when the row sits wholly left or right of the confirm dialog's panel. */
function clearOfConfirmPanel(container: HTMLElement, taskId: string): boolean {
	const row = container.querySelector(`[data-task-id="${taskId}"]`);
	const panel = document.querySelector("[data-confirm-panel]");
	if (!row || !panel) return false;
	const r = row.getBoundingClientRect();
	const p = panel.getBoundingClientRect();
	return r.right <= p.left || r.left >= p.right;
}

/**
 * Reveals a row while `token` holds (one completion dialog on screen), then restores the
 * list's scroll. It holds the selected row's reveal meanwhile, which replays a move it
 * missed. Returns whether the row clears the dialog panel sideways, so it may be drawn above it.
 */
export function useRevealRowWhile(
	containerRef: RefObject<HTMLElement | null>,
	taskId: string | null,
	token: unknown,
	positionKey: string | null,
): boolean {
	const [clear, setClear] = useState(false);
	useLayoutEffect(() => {
		const container = containerRef.current;
		if (!container || !taskId || token == null) {
			setClear(false);
			return;
		}
		const check = () => setClear(clearOfConfirmPanel(container, taskId));
		check();
		window.addEventListener("resize", check);
		return () => window.removeEventListener("resize", check);
		// containerRef is a stable ref; the dialog and the row's place are the triggers.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [token, positionKey]);

	useLayoutEffect(() => {
		const container = containerRef.current;
		if (!container || !taskId || token == null || !positionKey) return;
		const release = holdSelectedRowReveal(container);
		const before = container.scrollTop;
		let framesLeft = RETRY_FRAMES;
		let frame: number | null = null;
		const step = () => {
			frame = null;
			const g = measure(container, taskId);
			const target = g ? computeRevealScrollTop(g) : null;
			if (target === null || --framesLeft <= 0) return;
			container.scrollTop = target;
			frame = requestAnimationFrame(step);
		};
		step();
		return () => {
			if (frame !== null) cancelAnimationFrame(frame);
			container.scrollTop = before;
			// The restore's scroll event fires in the next frame's scroll steps, before rAF callbacks: release after it.
			requestAnimationFrame(release);
		};
		// containerRef is a stable ref; the dialog and the row's place are the triggers.
		// eslint-disable-next-line react-hooks/exhaustive-deps
	}, [token, positionKey]);
	return clear;
}
