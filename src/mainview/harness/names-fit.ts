import { type RefObject, useLayoutEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

/** On a part that is there only beside a name: folded, it keeps its width and is out of the flow. */
export const FOLDS_ATTR = "data-folds";
export const FOLDED = "pointer-events-none absolute end-0 opacity-0 [clip-path:inset(50%)]";
/** On a tab's own text, which the row may cut short. */
export const TAB_TEXT_ATTR = "data-tab-text";

const px = (value: string) => Number.parseFloat(value) || 0;
const gapOf = (el: Element) => px(getComputedStyle(el).columnGap);
const sum = (widths: number[], gap: number) => widths.reduce((total, width) => total + width, 0) + Math.max(0, widths.length - 1) * gap;

/** With its text in full, up to the width a tab may have. */
function tabWidth(tab: HTMLElement): number {
	const text = tab.querySelector<HTMLElement>(`[${TAB_TEXT_ATTR}]`);
	const full = tab.offsetWidth + (text ? text.scrollWidth - text.clientWidth : 0);
	return Math.min(full, px(getComputedStyle(tab).maxWidth) || full);
}

/** Measure either layout independently of the one currently shown. */
function buttonWidth(button: HTMLElement, named: boolean): number {
	const style = getComputedStyle(button);
	const edges = px(style.paddingLeft) + px(style.paddingRight) + px(style.borderLeftWidth) + px(style.borderRightWidth);
	const parts = [...button.children].filter((part) => named || !part.hasAttribute(FOLDS_ATTR));
	const content = sum(parts.map((part) => part.getBoundingClientRect().width), gapOf(button));
	return Math.max(px(style.minWidth), edges + content);
}

/** Width with full tabs and either named or icon-only buttons. */
export function rowWidth(row: HTMLElement, named: boolean): number {
	const parts = [...row.querySelectorAll<HTMLElement>("[data-row-part]")].filter((part) => part.offsetParent !== null).map((part) => {
		// It gives way first: only the gap before it counts.
		if (part.dataset.rowPart === "rest") return 0;
		const inside = [...part.querySelectorAll<HTMLElement>("button")];
		if (part.dataset.rowPart === "tabs") return sum(inside.map(tabWidth), gapOf(part));
		return part.dataset.rowPart === "names" ? sum(inside.map((button) => buttonWidth(button, named)), gapOf(part)) : part.offsetWidth;
	});
	return sum(parts, gapOf(row));
}

const namesFit = (row: HTMLElement): boolean => rowWidth(row, true) <= row.clientWidth;

/**
 * Whether the names in `row` fit beside its tabs with their text in full. Asked before paint, when `content` changes
 * and when the row or a part of it is another width, so nothing is seen to fold and unfold.
 */
export function useNamesFit(row: RefObject<HTMLElement | null>, content: string): boolean {
	const [fit, setFit] = useState(true);
	const now = useRef(fit);
	now.current = fit;
	useLayoutEffect(() => {
		const box = row.current;
		if (!box) return;
		setFit(namesFit(box));
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => {
			const next = namesFit(box);
			if (next !== now.current) flushSync(() => setFit(next));
		});
		for (const each of [box, ...box.querySelectorAll('[data-row-part="fixed"]')]) observer.observe(each);
		return () => observer.disconnect();
	}, [row, content]);
	return fit;
}
