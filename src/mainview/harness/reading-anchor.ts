/**
 * Keeps the line a reader is on in place while the chat changes above and around it: rows dropped from the top,
 * a tool step folding, a streamed reply replaced by its stored copy, a new text size.
 */
interface HeldLine {
	element: Element;
	/** The element's top from the start of the scrolled content, so the reader's own scrolling never counts as a shift. */
	top: number;
	height: number;
	/** The stored messages of its row: a page can bring the same text again. */
	ids: string[];
}

export interface ReadingPlace {
	/** In order of preference: a line can fold away or be replaced, and then the next one says where the reader was. */
	lines: HeldLine[];
	scrollTop: number;
}

/** Marks a row that says more messages can load: never the line a reader holds. */
export const PAGE_EDGE_ATTR = "data-page-edge";

const ENTRY_ROW = "[data-entry-id]";
const idsOf = (row: Element | null): string[] => (row?.getAttribute("data-entry-id") ?? "").split(" ").filter(Boolean);

const TEXT_BLOCKS = "p, li, pre, tr, h1, h2, h3, h4, h5, h6, blockquote, figure, img, summary";
const BLOCKS = `${TEXT_BLOCKS}, [data-testid]`;

/** The block at the scroller's top line, then every block that starts in view. */
export function captureReadingPlace(scroller: HTMLElement, content: HTMLElement): ReadingPlace {
	const view = scroller.getBoundingClientRect();
	const { scrollTop } = scroller;
	const topLine = view.top + 1;
	const held = (element: Element, rect: DOMRect): HeldLine => ({ element, top: rect.top - view.top + scrollTop, height: rect.height, ids: idsOf(element.closest(ENTRY_ROW)) });
	const inView: HeldLine[] = [];
	let cut: HeldLine | null = null;
	let around: HeldLine | null = null;
	for (const row of content.children) {
		// The page edges stay where they are while messages come in beside them.
		if (row.hasAttribute(PAGE_EDGE_ATTR)) continue;
		const rowRect = row.getBoundingClientRect();
		if (rowRect.bottom <= topLine) continue;
		if (rowRect.top >= view.bottom) break;
		for (const block of [row, ...row.querySelectorAll(BLOCKS)]) {
			const rect = block === row ? rowRect : block.getBoundingClientRect();
			if (rect.height === 0 || rect.bottom <= topLine || rect.top >= view.bottom) continue;
			if (rect.top > topLine) inView.push(held(block, rect));
			// A frame around other blocks keeps its own top while what is in it moves: only a last resort.
			else if (block.matches(TEXT_BLOCKS) || !block.querySelector(BLOCKS)) {
				if (!cut || rect.height < cut.height) cut = held(block, rect);
			} else if (!around || rect.height < around.height) around = held(block, rect);
		}
	}
	return { lines: [...(cut ? [cut] : []), ...inView, ...(around ? [around] : [])], scrollTop };
}

/** The rows of its messages now: a step's row is mounted again as the page's edge moves along its calls. */
function rowsOf(line: HeldLine, content: HTMLElement): Element[] {
	return line.ids.length === 0 ? [] : [...content.querySelectorAll(ENTRY_ROW)].filter((row) => idsOf(row).some((id) => line.ids.includes(id)) && row.getBoundingClientRect().height > 0);
}

/** A line whose element was replaced (a streamed reply stored, a row mounted again), found by its text. */
function replacementsOf(line: HeldLine, content: HTMLElement): Element[] {
	const text = line.element.textContent;
	if (!text?.trim()) return [];
	const within = line.ids.length === 0 ? [content] : rowsOf(line, content);
	return within.flatMap((part) => [...part.querySelectorAll(line.element.tagName)]).filter((element) => element.textContent === text && element.getBoundingClientRect().height > 0);
}

/**
 * Scrolls by as much as the held line moved. With `rescaled`, a line cut by the top edge keeps the same share of it
 * above; otherwise its top stays put, so a paragraph still being written grows downwards.
 */
export function restoreReadingPlace(scroller: HTMLElement, content: HTMLElement, place: ReadingPlace, rescaled = false): void {
	const topOf = (element: Element) => element.getBoundingClientRect().top - scroller.getBoundingClientRect().top + scroller.scrollTop;
	const hold = (line: HeldLine, element: Element) => {
		const above = place.scrollTop - line.top;
		const stretch = rescaled && above > 0 && line.height > 0 ? above * (element.getBoundingClientRect().height / line.height - 1) : 0;
		const shift = topOf(element) - line.top + stretch;
		if (Math.abs(shift) >= 1) scroller.scrollTop += shift;
	};
	let row: { line: HeldLine; element: Element } | null = null;
	let repeated: { line: HeldLine; elements: Element[] } | null = null;
	for (const line of place.lines) {
		if (line.element.isConnected) {
			if (line.element.getBoundingClientRect().height === 0) continue;
			return hold(line, line.element);
		}
		const elements = replacementsOf(line, content);
		if (elements.length === 1) return hold(line, elements[0]);
		if (elements.length > 1) repeated ??= { line, elements };
		if (line.element.matches(ENTRY_ROW) && row === null) {
			const [element] = rowsOf(line, content);
			if (element) row = { line, element };
		}
	}
	if (!repeated) {
		if (row) hold(row.line, row.element);
		return;
	}
	const { line, elements } = repeated;
	hold(line, elements.reduce((best, element) => (Math.abs(topOf(element) - line.top) < Math.abs(topOf(best) - line.top) ? element : best)));
}
