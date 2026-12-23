import { DISCUSSION_CONTEXT_CHARS, type HarnessDiscussionAnchor } from "../../shared/harness-discussions";
import { isUnseen, REPLY_ENTRY_ATTR } from "./reply-selection";

/**
 * Finds a discussion's text in the reply on screen. Whitespace is left out on both sides, so a reflow, a repaint of the
 * Markdown or a reload finds the same words; the quote's place among equal ones and the text around it tell them apart.
 */

interface Piece {
	node: Text;
	/** Where the node's text starts in `text`. */
	start: number;
}

interface SeenText {
	text: string;
	pieces: Piece[];
}

const strip = (text: string) => text.replace(/\s+/g, "");

/** The elements holding the text of stored message `entryId`, in reading order: a reply may have several. */
export function replyRoots(stream: ParentNode, entryId: string): HTMLElement[] {
	return [...stream.querySelectorAll<HTMLElement>(`[${REPLY_ENTRY_ATTR}="${CSS.escape(entryId)}"]`)];
}

function seenText(roots: readonly HTMLElement[]): SeenText {
	const pieces: Piece[] = [];
	const hidden = new Map<Element, boolean>();
	let text = "";
	for (const root of roots) {
		const unseen = (element: Element | null): boolean => {
			if (!element || element === root) return false;
			const known = hidden.get(element);
			if (known !== undefined) return known;
			const result = isUnseen(element) || unseen(element.parentElement);
			hidden.set(element, result);
			return result;
		};
		const walker = root.ownerDocument.createTreeWalker(root, NodeFilter.SHOW_TEXT);
		for (let node = walker.nextNode() as Text | null; node; node = walker.nextNode() as Text | null) {
			const own = strip(node.data);
			if (!own || unseen(node.parentElement)) continue;
			pieces.push({ node, start: text.length });
			text += own;
		}
	}
	return { text, pieces };
}

/** The offset in `data` of its `count`-th character that is not whitespace. */
function rawOffset(data: string, count: number): number {
	let left = count;
	for (let index = 0; index < data.length; index++) {
		if (/\s/.test(data[index])) continue;
		if (left === 0) return index;
		left--;
	}
	return data.length;
}

function occurrences(text: string, quote: string): number[] {
	const found: number[] = [];
	for (let at = text.indexOf(quote); at >= 0; at = text.indexOf(quote, at + 1)) found.push(at);
	return found;
}

/** The anchor of `range`, which lies in the text of one stored reply and reads `excerpt`; null when it cannot be placed. */
export function anchorOf(range: Range, excerpt: string, stream: ParentNode): HarnessDiscussionAnchor | null {
	const from = range.startContainer instanceof Element ? range.startContainer : range.startContainer.parentElement;
	const entryId = from?.closest(`[${REPLY_ENTRY_ATTR}]`)?.getAttribute(REPLY_ENTRY_ATTR);
	const quote = strip(excerpt);
	if (!entryId || !quote) return null;
	const { text, pieces } = seenText(replyRoots(stream, entryId));
	const first = pieces.find((piece) => range.intersectsNode(piece.node) && (piece.node !== range.startContainer || strip(piece.node.data.slice(range.startOffset))));
	if (!first) return null;
	const start = first.start + (first.node === range.startContainer ? strip(first.node.data.slice(0, range.startOffset)).length : 0);
	const all = occurrences(text, quote);
	if (all.length === 0) return null;
	const nth = all.reduce((best, at, index) => (Math.abs(at - start) < Math.abs(all[best] - start) ? index : best), 0);
	const end = all[nth] + quote.length;
	return { entryId, quote: excerpt, before: text.slice(Math.max(0, all[nth] - DISCUSSION_CONTEXT_CHARS), all[nth]), after: text.slice(end, end + DISCUSSION_CONTEXT_CHARS), nth };
}

function agreement(text: string, at: number, length: number, anchor: HarnessDiscussionAnchor): number {
	let score = 0;
	for (let index = 1; index <= anchor.before.length && text[at - index] === anchor.before[anchor.before.length - index]; index++) score++;
	for (let index = 0; index < anchor.after.length && text[at + length + index] === anchor.after[index]; index++) score++;
	return score;
}

/** The text of `anchor` as one range per text node, in order; empty when the reply on screen no longer reads so. */
export function anchorRanges(anchor: HarnessDiscussionAnchor, stream: ParentNode): Range[] {
	const quote = strip(anchor.quote);
	const { text, pieces } = seenText(replyRoots(stream, anchor.entryId));
	const all = quote ? occurrences(text, quote) : [];
	if (all.length === 0) return [];
	let at = all[Math.min(anchor.nth, all.length - 1)];
	let best = agreement(text, at, quote.length, anchor);
	for (const other of all) {
		const score = agreement(text, other, quote.length, anchor);
		if (score > best) [at, best] = [other, score];
	}
	const end = at + quote.length;
	return pieces.flatMap((piece, index) => {
		const until = pieces[index + 1]?.start ?? text.length;
		if (until <= at || piece.start >= end) return [];
		const range = piece.node.ownerDocument.createRange();
		range.setStart(piece.node, rawOffset(piece.node.data, Math.max(0, at - piece.start)));
		range.setEnd(piece.node, rawOffset(piece.node.data, Math.min(until, end) - piece.start - 1) + 1);
		return [range];
	});
}
