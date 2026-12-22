import { type RefObject, useEffect } from "react";
import { historyMatcher } from "../../shared/harness-history-search";
import { clearFindHighlights, type FindHighlightNames, paintFindRangeSets } from "../utils/find-in-dom";
import { rowsOf } from "./chat-window-view";
import { CHAT_TEXT_ATTR } from "./reply-selection";

/**
 * Paints a chat search over the messages the window holds. The transcript swaps its rows as the reader scrolls and
 * the agent streams, so the marks are read again from the DOM instead of being kept.
 */

/** A card whose text search reads although it is not quotable chat text: another agent's message, a question. */
export const CHAT_SEARCH_ATTR = "data-chat-search";
/** The found message with no visible match: it is inside a pasted chip or in Markdown the reader does not see. */
export const FOUND_ROW_ATTR = "data-chat-found";

const NAMES: FindHighlightNames = { rest: "dev3-chat-find", active: "dev3-chat-find-active" };
const SEARCHED = `[${CHAT_TEXT_ATTR}], [${CHAT_SEARCH_ATTR}]`;
/** Streamdown skips the layout of these while they are off screen. */
const CODE_BLOCK = "[data-streamdown='code-block']";
const NOT_SAID = "time, .sr-only, [aria-hidden='true'], [data-quote-skip]";
const INLINE = /^(A|ABBR|B|BUTTON|CODE|DEL|EM|I|KBD|MARK|S|SMALL|SPAN|STRONG|SUB|SUP|U)$/;
/** Enough for a window of messages; past it a one-letter query would only cost time. */
const MAX_RANGES = 3000;
const REPAINT_MS = 120;

function blockOf(node: Node, root: Element): Element {
	let element = node.parentElement ?? root;
	while (element !== root && INLINE.test(element.tagName) && element.parentElement) element = element.parentElement;
	return element;
}

/** Every match in one searched element, across its inline tags; the end of a block counts as a space. */
function rangesIn(root: HTMLElement, matcher: RegExp, limit: number): Range[] {
	const doc = root.ownerDocument;
	const walker = doc.createTreeWalker(root, NodeFilter.SHOW_TEXT, {
		acceptNode: (node) => (!node.nodeValue || node.parentElement?.closest(NOT_SAID) ? NodeFilter.FILTER_REJECT : NodeFilter.FILTER_ACCEPT),
	});
	const nodes: { node: Node; start: number; end: number }[] = [];
	let text = "";
	let block: Element | null = null;
	for (let node = walker.nextNode(); node; node = walker.nextNode()) {
		const own = blockOf(node, root);
		if (block && own !== block) text += "\n";
		block = own;
		nodes.push({ node, start: text.length, end: text.length + (node.nodeValue as string).length });
		text += node.nodeValue;
	}
	const ranges: Range[] = [];
	let first = 0;
	matcher.lastIndex = 0;
	for (let match = matcher.exec(text); match && ranges.length < limit; match = matcher.exec(text)) {
		const to = match.index + match[0].length;
		while (first + 1 < nodes.length && nodes[first].end <= match.index) first++;
		let last = first;
		while (last + 1 < nodes.length && nodes[last].end < to) last++;
		const range = doc.createRange();
		range.setStart(nodes[first].node, Math.max(0, match.index - nodes[first].start));
		range.setEnd(nodes[last].node, Math.min(to, nodes[last].end) - nodes[last].start);
		ranges.push(range);
	}
	return ranges;
}

export function chatSearchRanges(root: HTMLElement, query: string, limit = MAX_RANGES): Range[] {
	const matcher = historyMatcher(query);
	if (!matcher) return [];
	const ranges: Range[] = [];
	const elements = [...(root.matches(SEARCHED) ? [root] : []), ...root.querySelectorAll<HTMLElement>(SEARCHED)];
	for (const element of elements) {
		if (ranges.length >= limit) break;
		// A card and the chat text inside it are read once, from the card.
		if (element.parentElement?.closest(SEARCHED)) continue;
		ranges.push(...rangesIn(element, matcher, limit - ranges.length));
	}
	return ranges;
}

/** Where a jump puts the reader; null when the row shows no match, and the message itself is the place. */
export function chatSearchTarget(row: HTMLElement, query: string): Range | null {
	const range = chatSearchRanges(row, query, 1)[0];
	if (!range) return null;
	// WebKit gives text in a block it skips off screen (`content-visibility: auto`) no place: lay that block out first.
	const block = range.startContainer.parentElement?.closest<HTMLElement>(CODE_BLOCK);
	if (block) block.style.contentVisibility = "visible";
	return range;
}

/** Whether `cover` lies over the found message's first match, or over the message when it shows none. */
export function coversFound(cover: Element, root: HTMLElement, query: string, entryId: string): boolean {
	const rows = rowsOf(root, entryId);
	const place = rows.map((row) => chatSearchTarget(row, query)).find((range) => range !== null) ?? rows[0];
	if (!place) return false;
	const found = place.getBoundingClientRect();
	const over = cover.getBoundingClientRect();
	return found.top < over.bottom && found.bottom > over.top && found.left < over.right && found.right > over.left;
}

function paint(root: HTMLElement, query: string, entryId: string | null): void {
	const rows = entryId ? rowsOf(root, entryId) : [];
	const rest: Range[] = [];
	const active: Range[] = [];
	for (const range of chatSearchRanges(root, query)) (rows.some((row) => row.contains(range.startContainer)) ? active : rest).push(range);
	paintFindRangeSets(rest, active, NAMES);
	const marked = active.length === 0 ? rows : [];
	for (const row of root.querySelectorAll(`[${FOUND_ROW_ATTR}]`)) if (!marked.includes(row as HTMLElement)) row.removeAttribute(FOUND_ROW_ATTR);
	for (const row of marked) row.setAttribute(FOUND_ROW_ATTR, "");
}

/** Keeps the marks of `query` on the transcript while it is searched; `entryId` is the message last jumped to. */
export function useChatSearchHighlight(scrollRef: RefObject<HTMLElement | null>, query: string, entryId: string | null): void {
	useEffect(() => {
		const root = scrollRef.current;
		if (!root || !query.trim()) return;
		let timer: ReturnType<typeof setTimeout> | null = null;
		paint(root, query, entryId);
		// Attributes are not watched: marking the found row would answer itself.
		const observer = new MutationObserver(() => {
			timer ??= setTimeout(() => {
				timer = null;
				paint(root, query, entryId);
			}, REPAINT_MS);
		});
		observer.observe(root, { childList: true, characterData: true, subtree: true });
		return () => {
			observer.disconnect();
			if (timer) clearTimeout(timer);
			clearFindHighlights(NAMES);
			for (const row of root.querySelectorAll(`[${FOUND_ROW_ATTR}]`)) row.removeAttribute(FOUND_ROW_ATTR);
		};
	}, [scrollRef, query, entryId]);
}
