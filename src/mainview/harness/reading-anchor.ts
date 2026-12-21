/**
 * Keeps the line a reader is on in place while the chat's text size changes above and around it.
 * A stuck-to-bottom transcript needs none of this: its resize observer follows the bottom.
 */
export interface ReadingAnchor {
	element: Element;
	/** The element's top relative to the scroller's top; negative when it starts above the fold. */
	offset: number;
	height: number;
}

const BLOCKS = "p, li, pre, tr, h1, h2, h3, h4, h5, h6, blockquote, figure, img, summary, [data-testid]";

/** The smallest block of the stream that holds the scroller's top line, else the row it falls in. */
export function captureReadingAnchor(scroller: HTMLElement, content: HTMLElement): ReadingAnchor | null {
	const top = scroller.getBoundingClientRect().top + 1;
	const row = [...content.children].find((child) => child.getBoundingClientRect().bottom > top);
	if (!row) return null;
	let best: Element = row;
	let bestRect = row.getBoundingClientRect();
	for (const candidate of row.querySelectorAll(BLOCKS)) {
		const rect = candidate.getBoundingClientRect();
		if (rect.height > 0 && rect.top <= top && rect.bottom > top && rect.height < bestRect.height) {
			best = candidate;
			bestRect = rect;
		}
	}
	return { element: best, offset: bestRect.top - (top - 1), height: bestRect.height };
}

/** Scrolls so the anchor sits where it was; one cut across the fold keeps the same share of it above. */
export function restoreReadingAnchor(scroller: HTMLElement, anchor: ReadingAnchor): void {
	if (!anchor.element.isConnected) return;
	const rect = anchor.element.getBoundingClientRect();
	const target = anchor.offset >= 0 || anchor.height === 0 ? anchor.offset : anchor.offset * (rect.height / anchor.height);
	const now = rect.top - scroller.getBoundingClientRect().top;
	scroller.scrollTop += now - target;
}
