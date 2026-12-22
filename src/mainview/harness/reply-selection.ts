
/** Marks the root of an agent reply whose text may be quoted into a review comment. */
export const REPLY_QUOTE_ATTR = "data-reply-quote";
/** Set on a reply still streaming: its DOM is replaced under any selection, so it offers nothing. */
export const REPLY_STREAMING_ATTR = "data-reply-streaming";
/** The stored message a reply's text is from; absent while it is not stored yet, so nothing can be anchored to it. */
export const REPLY_ENTRY_ATTR = "data-reply-entry";
/** Marks the root of chat text the selection menu serves: an agent reply, or the text of the user's own message. */
export const CHAT_TEXT_ATTR = "data-chat-text";

/** Controls, hidden and assistive-only nodes: a quote holds only the text the user saw selected. */
const NOT_QUOTED = [
	"button",
	"input",
	"textarea",
	"select",
	"script",
	"style",
	"template",
	"iframe",
	"svg",
	"img",
	"[hidden]",
	"[aria-hidden='true']",
	".sr-only",
	"details:not([open]) > :not(summary)",
	// Reply chrome inside the text, such as a code block's language and Copy header.
	"[data-quote-skip]",
].join(",");

/** Blocks that end a line; the second set also leaves a blank line, as a paragraph does. */
const LINE = new Set(["DIV", "LI", "TR", "DT", "DD", "SUMMARY", "SECTION", "ARTICLE"]);
const PARAGRAPH = new Set(["P", "UL", "OL", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "TABLE", "HR", "DL", "DETAILS", "FIGURE"]);
const CELL = new Set(["TD", "TH"]);
// Placeholders while whitespace is normalised: a paragraph break, and the line breaks,
// spaces and tabs of preformatted text, which must come out exactly as written.
const PARA = "\u0001";
const PRE_NL = "\u0002";
const PRE_SP = "\u0003";
const PRE_TAB = "\u0004";

function chatTextRootOf(node: Node | null): HTMLElement | null {
	const element = node instanceof Element ? node : node?.parentElement ?? null;
	return element?.closest<HTMLElement>(`[${CHAT_TEXT_ATTR}]`) ?? null;
}

const PRE_WHITE_SPACE = new Set(["pre", "pre-wrap", "pre-line", "break-spaces"]);
const INLINE_DISPLAY = /^(inline|contents|ruby)/;

function styleOf(element: Element): CSSStyleDeclaration | null {
	return typeof getComputedStyle === "function" ? getComputedStyle(element) : null;
}

/** Hidden by CSS as well as by markup: a code block's own language header is `display: none`, never seen. */
function unseen(element: Element, style: CSSStyleDeclaration | null): boolean {
	return element.matches(NOT_QUOTED) || style?.display === "none" || style?.visibility === "hidden" || style?.visibility === "collapse";
}

export function isUnseen(element: Element): boolean {
	return unseen(element, styleOf(element));
}

function keepsWhitespace(element: Element | null): boolean {
	if (!element) return false;
	if (element.closest("pre")) return true;
	const whiteSpace = styleOf(element)?.whiteSpace ?? "";
	return PRE_WHITE_SPACE.has(whiteSpace);
}

function pushText(text: string, out: string[], pre: boolean): void {
	out.push(pre ? text.replace(/\n/g, PRE_NL).replace(/ /g, PRE_SP).replace(/\t/g, PRE_TAB) : text.replace(/\s+/g, " "));
}

function serialize(node: Node, range: Range, out: string[], pre: boolean): void {
	if (node.nodeType === Node.TEXT_NODE) {
		let text = node.nodeValue ?? "";
		if (node === range.endContainer) text = text.slice(0, range.endOffset);
		if (node === range.startContainer) text = text.slice(range.startOffset);
		pushText(text, out, pre);
		return;
	}
	if (!(node instanceof Element)) return;
	const style = styleOf(node);
	if (unseen(node, style)) return;
	const tag = node.tagName;
	if (tag === "BR") { out.push("\n"); return; }
	const cell = CELL.has(tag);
	const blockLevel = !cell && (LINE.has(tag) || (style !== null && style.display !== "" && !INLINE_DISPLAY.test(style.display)));
	const edge = PARAGRAPH.has(tag) ? `\n${PARA}\n` : blockLevel ? "\n" : "";
	out.push(edge);
	// A row reads as one line with its cells tab-separated, as a spreadsheet pastes it.
	if (cell && node.previousElementSibling && CELL.has(node.previousElementSibling.tagName)) out.push("\t");
	const inPre = pre || tag === "PRE" || PRE_WHITE_SPACE.has(style?.whiteSpace ?? "");
	for (const child of Array.from(node.childNodes)) if (range.intersectsNode(child)) serialize(child, range, out, inPre);
	out.push(edge);
}

/**
 * The selected text of a reply as plain text: line breaks where blocks, list items and
 * code lines break, Markdown emphasis dropped, controls and anything hidden — by markup
 * or by CSS — left out. Walks the live nodes the range covers, so what is quoted is what
 * the user saw selected.
 */
export function rangeQuoteText(range: Range): string {
	const common = range.commonAncestorContainer;
	const commonElement = common instanceof Element ? common : common.parentElement;
	const out: string[] = [];
	if (commonElement?.closest(NOT_QUOTED)) return "";
	if (common.nodeType === Node.TEXT_NODE) serialize(common, range, out, keepsWhitespace(commonElement));
	else for (const child of Array.from(common.childNodes)) if (range.intersectsNode(child)) serialize(child, range, out, keepsWhitespace(commonElement));
	return out
		.join("")
		.replace(/ {2,}/g, " ")
		.replace(/[ \t]*\n[\s\u0001]*/g, (run) => (run.includes(PARA) ? "\n\n" : "\n"))
		.replaceAll(PARA, "")
		.trim()
		.replaceAll(PRE_NL, "\n")
		.replaceAll(PRE_SP, " ")
		.replaceAll(PRE_TAB, "\t");
}

export interface ChatSelection {
	/** The selected text as plain text, never cut: the comment action refuses one over `REVIEW_CHAT_EXCERPT_LIMIT`. */
	excerpt: string;
	range: Range;
	root: HTMLElement;
	/** An agent reply's text, which a review comment may quote; the user's own words are only copied. */
	quotable: boolean;
}

function finished(root: HTMLElement): boolean {
	return root.getAttribute(REPLY_STREAMING_ATTR) !== "true";
}

/**
 * The selection as chat text, or null when it offers nothing: empty, collapsed, outside
 * `scroller`, spanning more than one message (a tool card or another message would ride
 * along), or inside a reply that is still streaming.
 */
export function readChatSelection(selection: Selection | null, scroller: HTMLElement | null): ChatSelection | null {
	if (!scroller || !selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
	const range = selection.getRangeAt(0);
	const root = chatTextRootOf(range.startContainer);
	if (!root || root !== chatTextRootOf(range.endContainer) || !scroller.contains(root) || !finished(root)) return null;
	const excerpt = rangeQuoteText(range);
	return excerpt ? { excerpt, range, root, quotable: root.hasAttribute(REPLY_QUOTE_ATTR) } : null;
}

/** What a right-click with nothing selected acts on: the nearest paragraph, item, heading, quote, fence or table. */
const TEXT_BLOCK = ".dev3-reply-code, pre, table, li, p, h1, h2, h3, h4, h5, h6, blockquote, dt, dd";

export interface ChatTextBlock {
	block: Element;
	root: HTMLElement;
	quotable: boolean;
}

/** The text block under a right-click, or null where the menu does not apply: controls, hidden chrome, a streaming reply. */
export function chatTextBlockAt(target: Node | null, scroller: HTMLElement | null): ChatTextBlock | null {
	const element = target instanceof Element ? target : target?.parentElement ?? null;
	const root = chatTextRootOf(element);
	if (!element || !root || !scroller?.contains(root) || !finished(root)) return null;
	for (let node: Element | null = element; node && node !== root.parentElement; node = node.parentElement) if (isUnseen(node)) return null;
	const nearest = element.closest(TEXT_BLOCK);
	const block = nearest && root.contains(nearest) ? nearest : root;
	return { block, root, quotable: root.hasAttribute(REPLY_QUOTE_ATTR) };
}
