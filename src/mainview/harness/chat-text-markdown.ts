import { CHAT_TEXT_ATTR, isUnseen, USER_QUOTE_ATTR } from "./reply-selection";

/**
 * A fragment of rendered chat text as Markdown: emphasis, inline code, links, headings, lists,
 * quotes, fences and tables written back from the live DOM, clipped to the range. The reply's
 * source cannot be mapped to a partial selection, so this rebuilds what the user saw selected;
 * the whole-message copy keeps using the authored source (`message-markdown.ts`).
 */
export function rangeMarkdown(range: Range): string {
	const common = range.commonAncestorContainer;
	const element = common instanceof Element ? common : common.parentElement;
	if (!element || hiddenUpTo(element)) return "";
	const pre = element.closest("pre");
	if (pre) return codeOf(pre, range);
	const table = element.closest("table");
	if (table && !element.closest("td, th")) return tableOf(table, range);
	const list = element.closest("ul, ol");
	if (element === list) return quoted(element, listOf(element, range, 0));
	// Inside one item: its marker only once the selection reaches into the item's nested list.
	const nested = element.tagName === "LI" && Array.from(element.children).some((child) => (child.tagName === "UL" || child.tagName === "OL") && range.intersectsNode(child));
	if (nested) return quoted(element, itemOf(element, range, 0));
	if (!isBlock(element) || element.closest("td, th, h1, h2, h3, h4, h5, h6")) return wrapInline(element, inline(common, range).trim());
	return quoted(element, joinBlocks(element.tagName === "BLOCKQUOTE" ? blockOf(element, range, 0) : blocksOf(element, range, 0)));
}

/** The whole of one block as Markdown — what a right-click on a paragraph, item, heading or fence copies. */
export function blockMarkdown(block: Element): string {
	const range = block.ownerDocument.createRange();
	range.selectNodeContents(block);
	const pre = block.closest("pre") ?? block.querySelector("pre");
	if (pre) return codeOf(pre, range);
	if (block.tagName === "TABLE") return tableOf(block, range);
	if (block.tagName === "LI") return quoted(block, itemOf(block, range, 0));
	return quoted(block, joinBlocks(blockOf(block, range, 0)));
}

const BLOCK_TAGS = new Set(["P", "DIV", "SECTION", "ARTICLE", "UL", "OL", "LI", "PRE", "BLOCKQUOTE", "H1", "H2", "H3", "H4", "H5", "H6", "TABLE", "HR", "DL", "DT", "DD", "DETAILS", "SUMMARY", "FIGURE"]);
const INLINE_DISPLAY = /^(inline|contents|ruby)/;
const MARKS: Record<string, string> = { STRONG: "**", B: "**", EM: "*", I: "*", DEL: "~~", S: "~~" };

function styleOf(element: Element): CSSStyleDeclaration | null {
	return typeof getComputedStyle === "function" ? getComputedStyle(element) : null;
}

function isBlock(element: Element): boolean {
	if (BLOCK_TAGS.has(element.tagName)) return true;
	const display = styleOf(element)?.display ?? "";
	return display !== "" && !INLINE_DISPLAY.test(display);
}

function hiddenUpTo(element: Element): boolean {
	for (let node: Element | null = element; node && !node.hasAttribute(CHAT_TEXT_ATTR); node = node.parentElement) if (isUnseen(node)) return true;
	return false;
}

function clipped(node: Node, range: Range): string {
	let text = node.nodeValue ?? "";
	if (node === range.endContainer) text = text.slice(0, range.endOffset);
	if (node === range.startContainer) text = text.slice(range.startOffset);
	return text;
}

function children(node: Node, range: Range): Node[] {
	return Array.from(node.childNodes).filter((child) => range.intersectsNode(child));
}

/** Marks stay tight to the words: `** bold **` is not bold, so surrounding spaces move outside. */
function mark(text: string, marker: string): string {
	const core = text.trim();
	if (!core) return text;
	const lead = text.slice(0, text.length - text.trimStart().length);
	const trail = text.slice(text.trimEnd().length);
	return `${lead}${marker}${core}${marker}${trail}`;
}

function codeSpan(text: string): string {
	if (!text) return "";
	const longest = Math.max(0, ...Array.from(text.matchAll(/`+/g), (run) => run[0].length));
	const fence = "`".repeat(longest + 1);
	const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
	return `${fence}${pad}${text}${pad}${fence}`;
}

function link(text: string, href: string | null): string {
	const label = text.trim();
	if (!href || !label) return text;
	const lead = text.slice(0, text.length - text.trimStart().length);
	const trail = text.slice(text.trimEnd().length);
	return `${lead}${label === href ? `<${href}>` : `[${label}](${href})`}${trail}`;
}

/** Code as written. Highlighters draw each line as a block-level span with no newline in it, so lines join on block edges. */
function rawText(node: Node, range: Range): string {
	if (node.nodeType === Node.TEXT_NODE) return clipped(node, range);
	if (!(node instanceof Element) || isUnseen(node)) return "";
	if (node.tagName === "BR") return "\n";
	let out = "";
	let previous: "none" | "block" | "inline" = "none";
	for (const child of children(node, range)) {
		const text = rawText(child, range);
		const block = child instanceof Element && isBlock(child);
		if (block && previous !== "none" && !(previous === "inline" && out.endsWith("\n"))) out += "\n";
		else if (!block && previous === "block" && text && !text.startsWith("\n")) out += "\n";
		out += text;
		previous = block ? "block" : text ? "inline" : previous;
	}
	return out;
}

/** Inline content of a node: text, emphasis, code spans and links, with whitespace collapsed as rendered. */
function inline(node: Node, range: Range): string {
	if (node.nodeType === Node.TEXT_NODE) return clipped(node, range).replace(/\s+/g, " ");
	if (!(node instanceof Element) || isUnseen(node)) return "";
	const tag = node.tagName;
	if (tag === "BR") return "\n";
	if (tag === "CODE") return codeSpan(rawText(node, range).replace(/\n/g, " "));
	const inner = children(node, range).map((child) => inline(child, range)).join("");
	if (MARKS[tag]) return mark(inner, MARKS[tag]);
	if (tag === "A") return link(inner, node.getAttribute("href"));
	return isBlock(node) ? ` ${inner} ` : inner;
}

/** A selection inside one paragraph keeps the marks of the elements around it: part of a bold phrase is still bold. */
function wrapInline(from: Element, text: string): string {
	if (!text) return "";
	let out = text;
	for (let node: Element | null = from; node && !isBlock(node) && !node.hasAttribute(CHAT_TEXT_ATTR); node = node.parentElement) {
		if (node.tagName === "CODE") out = codeSpan(out);
		else if (MARKS[node.tagName]) out = mark(out, MARKS[node.tagName]);
		else if (node.tagName === "A") out = link(out, node.getAttribute("href"));
	}
	return out;
}

function tidy(text: string): string {
	return text.replace(/[ \t]+\n/g, "\n").replace(/\n[ \t]+/g, "\n").replace(/ {2,}/g, " ").trim();
}

function joinBlocks(blocks: string[]): string {
	return blocks.filter((block) => block.trim()).join("\n\n");
}

/** A selection that starts and ends inside a quote is still a quote. */
function quoted(from: Element, text: string): string {
	let out = text;
	for (let node = from.parentElement?.closest("blockquote"); node && !node.hasAttribute(CHAT_TEXT_ATTR); node = node.parentElement?.closest("blockquote")) out = quote(out);
	return out;
}

function quote(text: string): string {
	return text.split("\n").map((line) => (line ? `> ${line}` : ">")).join("\n");
}

/** Block children of a container, with runs of inline content between them as paragraphs. */
function blocksOf(container: Node, range: Range, depth: number): string[] {
	const out: string[] = [];
	let run = "";
	const flush = () => {
		const text = tidy(run);
		if (text) out.push(text);
		run = "";
	};
	for (const child of children(container, range)) {
		if (child instanceof Element && !isUnseen(child) && isBlock(child)) {
			flush();
			out.push(...blockOf(child, range, depth));
		} else run += inline(child, range);
	}
	flush();
	return out;
}

function blockOf(element: Element, range: Range, depth: number): string[] {
	const tag = element.tagName;
	if (/^H[1-6]$/.test(tag)) {
		const text = tidy(inline(element, range));
		return text ? [`${"#".repeat(Number(tag[1]))} ${text}`] : [];
	}
	if (tag === "PRE") return [codeOf(element, range)];
	if (tag === "UL" || tag === "OL") return [listOf(element, range, depth)];
	if (tag === "LI") return [itemOf(element, range, depth)];
	if (tag === "TABLE") return [tableOf(element, range)];
	if (tag === "HR") return ["---"];
	if (tag === "BLOCKQUOTE") {
		const text = joinBlocks(blocksOf(element, range, depth));
		return text ? [quote(text)] : [];
	}
	const fence = element.querySelector("pre");
	if (fence && range.intersectsNode(fence) && element.matches("[data-streamdown='code-block'], .dev3-reply-code")) return [codeOf(fence, range)];
	return blocksOf(element, range, depth);
}

function itemMarker(item: Element): string {
	const list = item.parentElement;
	if (list?.tagName !== "OL") return "-";
	const start = Number(list.getAttribute("start") ?? "1") || 1;
	const index = Array.from(list.children).filter((child) => child.tagName === "LI").indexOf(item);
	return `${start + Math.max(0, index)}.`;
}

/** One item with its marker; its own nested list and later paragraphs are indented under it. */
function itemOf(item: Element, range: Range, depth: number): string {
	const body = blocksOf(item, range, depth + 1).join("\n");
	// Only the nested list is selected, not the item's own words: no marker for words that are not there.
	const lead = children(item, range).find((child) => child.nodeType !== Node.TEXT_NODE || child.nodeValue?.trim());
	if (lead instanceof Element && (lead.tagName === "UL" || lead.tagName === "OL")) return body;
	const marker = itemMarker(item);
	const indent = " ".repeat(marker.length + 1);
	if (!body.trim()) return "";
	const [first, ...rest] = body.split("\n");
	return [`${marker} ${first}`, ...rest.map((line) => (line ? `${indent}${line}` : line))].join("\n");
}

function listOf(list: Element, range: Range, depth: number): string {
	return children(list, range)
		.filter((child): child is Element => child instanceof Element && child.tagName === "LI")
		.map((item) => itemOf(item, range, depth))
		.filter(Boolean)
		.join("\n");
}

/** Code stays code: a fence with the block's language, or a code span when the selection is part of one line. */
function codeOf(pre: Element, range: Range): string {
	const whole = range.startContainer === pre || !pre.contains(range.startContainer) || !pre.contains(range.endContainer);
	const text = rawText(pre, range).replace(/\n$/, "");
	if (!text) return "";
	const quoteMark = pre.getAttribute(USER_QUOTE_ATTR);
	// The user's own quote block: part of it is plain text, all of it goes back as it was typed.
	if (quoteMark) return whole ? `${quoteMark}\n${text}\n${quoteMark}` : text;
	if (!whole && !text.includes("\n")) return codeSpan(text);
	const language = pre.closest("[data-streamdown='code-block']")?.getAttribute("data-language") ?? "";
	const longest = Math.max(0, ...Array.from(text.matchAll(/^`{3,}/gm), (run) => run[0].length));
	const fence = "`".repeat(Math.max(3, longest + 1));
	return `${fence}${language}\n${text}\n${fence}`;
}

function cellText(cell: Element, range: Range): string {
	return tidy(inline(cell, range)).replace(/\n/g, " ").replace(/\|/g, "\\|");
}

/** The selected rows as a table, under the table's whole header row so it still reads as one. */
function tableOf(table: Element, range: Range): string {
	const rows = Array.from(table.querySelectorAll("tr"));
	const head = rows.find((row) => row.parentElement?.tagName === "THEAD") ?? (rows[0]?.querySelector("th") ? rows[0] : undefined);
	const all = table.ownerDocument.createRange();
	all.selectNodeContents(table);
	const header = head ? Array.from(head.children).map((cell) => cellText(cell, all)) : null;
	const body = rows.filter((row) => row !== head && range.intersectsNode(row)).map((row) => Array.from(row.children).map((cell) => (range.intersectsNode(cell) ? cellText(cell, range) : "")));
	const width = Math.max(header?.length ?? 0, ...body.map((row) => row.length));
	if (!width || (!body.length && !header)) return "";
	const line = (cells: string[]) => `| ${Array.from({ length: width }, (_, index) => cells[index] ?? "").join(" | ")} |`;
	return [line(header ?? []), `| ${Array.from({ length: width }, () => "---").join(" | ")} |`, ...body.map(line)].join("\n");
}
