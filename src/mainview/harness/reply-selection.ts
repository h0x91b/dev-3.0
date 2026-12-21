
/** Marks the root of an agent reply whose text may be quoted into a review comment. */
export const REPLY_QUOTE_ATTR = "data-reply-quote";
/** Set on a reply still streaming: its DOM is replaced under any selection, so it offers nothing. */
export const REPLY_STREAMING_ATTR = "data-reply-streaming";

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

function replyRootOf(node: Node | null): HTMLElement | null {
	const element = node instanceof Element ? node : node?.parentElement ?? null;
	return element?.closest<HTMLElement>(`[${REPLY_QUOTE_ATTR}]`) ?? null;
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
	const blockLevel = LINE.has(tag) || (style !== null && style.display !== "" && !INLINE_DISPLAY.test(style.display));
	const edge = PARAGRAPH.has(tag) ? `\n${PARA}\n` : blockLevel ? "\n" : "";
	out.push(edge);
	if (CELL.has(tag)) out.push(" ");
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

export interface ReplySelection {
	/** The whole quote, never cut: the caller refuses one over `REVIEW_CHAT_EXCERPT_LIMIT`. */
	excerpt: string;
	range: Range;
}

/**
 * The selection as a quote, or null when it offers no comment: empty, collapsed, outside
 * `root`, spanning more than one reply (a tool card or the user's own message would ride
 * along), or inside a reply that is still streaming.
 */
export function readReplySelection(selection: Selection | null, root: HTMLElement | null): ReplySelection | null {
	if (!root || !selection || selection.rangeCount === 0 || selection.isCollapsed) return null;
	const range = selection.getRangeAt(0);
	const start = replyRootOf(range.startContainer);
	if (!start || start !== replyRootOf(range.endContainer) || !root.contains(start)) return null;
	if (start.getAttribute(REPLY_STREAMING_ATTR) === "true") return null;
	const excerpt = rangeQuoteText(range);
	return excerpt ? { excerpt, range } : null;
}
