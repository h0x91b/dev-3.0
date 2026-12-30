import { useLayoutEffect, useRef, useState, type RefObject } from "react";
import { watchPopups } from "./popup-presence";

export interface Box {
	left: number;
	top: number;
	width: number;
	height: number;
}

export interface Obstacle extends Box {
	/** `panel` is a confirmation dialog: its text says what the user is about to approve. */
	kind: "control" | "field" | "panel";
}

/** Air kept between the toast, the window edge and every control. */
const GAP_PX = 12;
const STEP_PX = 8;
/** A field is the last thing to cover; a panel's text only decides between spots that cover equal controls. */
const COVER_WEIGHT = { control: 1, field: 8, panel: 1e-6 };

const FIELD_SELECTOR = "textarea,select,input:not([type='hidden']),[contenteditable='true'],[role='textbox']";
const CONTROL_SELECTOR = `${FIELD_SELECTOR},button,a[href],summary,[role='button'],[role='menuitem'],[role='option'],[role='tab'],[role='slider'],[role='switch']`;
/** The still box around a toast card: the card itself slides in from outside the window. */
const TOAST_SLOT_SELECTOR = "[data-toast-slot]";
const PANEL_SELECTOR = "[data-confirm-panel]";
/** A confirmation's heading names what is approved: a control, even when the panel fills the window. */
const PANEL_HEADING_SELECTOR = "[data-confirm-panel] h2";

function overlap(at: Box, obstacle: Obstacle): number {
	const x = Math.min(at.left + at.width, obstacle.left + obstacle.width) - Math.max(at.left, obstacle.left);
	const y = Math.min(at.top + at.height, obstacle.top + obstacle.height) - Math.max(at.top, obstacle.top);
	return x > 0 && y > 0 ? x * y * COVER_WEIGHT[obstacle.kind] : 0;
}

/**
 * Where a toast raised from inside a popup goes: `current` while it is free; else `null`, the usual
 * top-right place (`home`), if free; else the nearest free spot straight below it; else the lowest
 * free spot (centred, right, left); else the one that covers the least.
 */
export function placeToast(
	size: { width: number; height: number },
	viewport: { width: number; height: number },
	obstacles: readonly Obstacle[],
	home: { left: number; top: number },
	current?: { left: number; top: number } | null,
): { left: number; top: number } | null {
	const covered = (at: { left: number; top: number }, gap: number) => {
		const box = { left: at.left - gap, top: at.top - gap, width: size.width + 2 * gap, height: size.height + 2 * gap };
		return obstacles.reduce((sum, obstacle) => sum + overlap(box, obstacle), 0);
	};
	const maxLeft = Math.max(0, viewport.width - size.width);
	const maxTop = Math.max(0, viewport.height - size.height);
	if (current && current.left <= maxLeft && current.top <= maxTop && covered(current, 0) === 0) return current;
	if (home.top <= maxTop && covered(home, 0) === 0) return null;
	const below = obstacles
		.map((obstacle) => Math.ceil(obstacle.top + obstacle.height + GAP_PX / 2))
		.filter((top) => top > home.top && top <= maxTop - GAP_PX)
		.sort((a, b) => a - b)
		.find((top) => covered({ left: home.left, top }, GAP_PX / 2) === 0);
	if (below !== undefined) return { left: home.left, top: below };

	const lefts = [maxLeft / 2, maxLeft - GAP_PX, GAP_PX].map((left) => Math.round(Math.min(maxLeft, Math.max(0, left))));
	let best = { left: lefts[0]!, top: Math.max(0, maxTop - GAP_PX) };
	let bestCovered = Number.POSITIVE_INFINITY;
	for (let top = Math.max(0, maxTop - GAP_PX); top >= 0; top -= STEP_PX) {
		for (const left of lefts) {
			const cost = covered({ left, top }, GAP_PX / 2);
			if (cost < bestCovered) {
				best = { left, top };
				bestCovered = cost;
			}
			if (cost === 0) return best;
		}
	}
	return best;
}

/** Controls, confirmations, their headings and toasts the user can reach now, bar what is inside `own`; a popup's backdrop hides the rest. */
function reachableObstacles(own: HTMLElement): Obstacle[] {
	const found: Obstacle[] = [];
	for (const el of document.querySelectorAll(`${CONTROL_SELECTOR},${PANEL_SELECTOR},${PANEL_HEADING_SELECTOR},${TOAST_SLOT_SELECTOR}`)) {
		if (own.contains(el)) continue;
		const rect = el.getBoundingClientRect();
		const left = Math.max(0, rect.left);
		const top = Math.max(0, rect.top);
		const width = Math.min(window.innerWidth, rect.right) - left;
		const height = Math.min(window.innerHeight, rect.bottom) - top;
		if (width <= 0 || height <= 0) continue;
		if (!el.matches(TOAST_SLOT_SELECTOR)) {
			const hit = document.elementsFromPoint(left + width / 2, top + height / 2)
				.find((node) => !own.contains(node) && !node.closest(TOAST_SLOT_SELECTOR));
			if (hit && !el.contains(hit) && !hit.contains(el)) continue;
		}
		found.push({ left, top, width, height, kind: el.matches(PANEL_SELECTOR) ? "panel" : el.matches(FIELD_SELECTOR) ? "field" : "control" });
	}
	return found;
}

/** The stack's place in the top-right column, also while it is out of that column. */
function homeSpot(stack: HTMLElement): { left: number; top: number } {
	const column = stack.parentElement!;
	const { right, top } = column.getBoundingClientRect();
	const above = stack.previousElementSibling?.getBoundingClientRect();
	const gap = Number.parseFloat(getComputedStyle(column).rowGap) || 0;
	return { left: right - stack.offsetWidth, top: above ? above.bottom + gap : top };
}

/** Keeps the stack inside `ref` clear of the popup's fields and buttons while `active`. */
export function useToastPlacement(
	ref: RefObject<HTMLElement | null>,
	active: boolean,
	stackVersion: unknown,
	columnTop: number,
): { left: number; top: number } | null {
	const [spot, setSpot] = useState<{ left: number; top: number } | null>(null);
	const spotRef = useRef(spot);
	const measureRef = useRef(() => {});
	measureRef.current = () => {
		const stack = active ? ref.current : null;
		let next: { left: number; top: number } | null = null;
		if (stack) {
			next = placeToast(
				{ width: stack.offsetWidth, height: stack.offsetHeight },
				{ width: window.innerWidth, height: window.innerHeight },
				reachableObstacles(stack),
				homeSpot(stack),
				spotRef.current,
			);
		}
		if (next?.left === spotRef.current?.left && next?.top === spotRef.current?.top) return;
		spotRef.current = next;
		setSpot(next);
	};
	useLayoutEffect(() => measureRef.current(), [active, stackVersion, columnTop]);
	useLayoutEffect(() => {
		if (!active) return;
		const measure = () => measureRef.current();
		const stopWatching = watchPopups(measure);
		window.addEventListener("resize", measure);
		window.addEventListener("scroll", measure, true);
		// A comment field grows as it is typed into.
		window.addEventListener("input", measure);
		return () => {
			stopWatching();
			window.removeEventListener("resize", measure);
			window.removeEventListener("scroll", measure, true);
			window.removeEventListener("input", measure);
		};
	}, [active]);
	return spot;
}
