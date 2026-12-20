/**
 * The allowlist behind a ```dev3 block in a harness reply: HTML the agent wrote becomes a plain tree of kept
 * nodes, which React then builds. Nothing is serialized and parsed again and nothing reaches `innerHTML`, so a
 * node is exactly what parse5 (the spec HTML parser) saw. See `decisions/2026/12/20/harness-inline-ui-blocks.md`.
 */
import { parseFragment } from "parse5";
import { findRefsInText, parseRefUri, type TaskPrRef } from "../../../shared/task-refs";

export const MAX_BLOCK_SOURCE_CHARS = 24_000;
export const MAX_BLOCK_ELEMENTS = 2_000;
export const MAX_BLOCK_DEPTH = 32;

const KEPT_TAGS = [
	"div", "span", "p", "br", "hr", "section", "header", "footer", "h2", "h3", "h4",
	"strong", "b", "em", "i", "u", "s", "small", "sub", "sup", "abbr", "code", "kbd", "pre", "blockquote",
	"a", "ul", "ol", "li", "dl", "dt", "dd",
	"table", "caption", "thead", "tbody", "tfoot", "tr", "th", "td",
	"progress", "details", "summary",
] as const;
export type BlockTag = (typeof KEPT_TAGS)[number];
const KEPT = new Set<string>(KEPT_TAGS);
const RENAMED: Record<string, BlockTag> = { h1: "h2", h5: "h4", h6: "h4" };

/** Gone with everything inside: active content, embedded resources, forms, and the parser's raw-text elements. */
const DROPPED_WITH_CONTENT = new Set([
	"script", "style", "template", "noscript", "iframe", "frame", "frameset", "object", "embed", "applet", "param",
	"svg", "math", "canvas", "img", "picture", "source", "video", "audio", "track", "map", "area",
	"link", "meta", "base", "title", "head", "form", "input", "button", "select", "option", "optgroup",
	"textarea", "datalist", "output", "dialog", "slot", "xmp", "plaintext", "noembed", "noframes", "portal",
]);

/** The only class tokens a block may carry. Everything else (Tailwind utilities, app classes) is reachable by name in the app. */
export const BLOCK_CLASSES: ReadonlySet<string> = new Set([
	"card", "pill", "status", "dot",
	"success", "warning", "danger", "accent", "neutral", "info",
	"title", "eyebrow", "muted", "small", "num", "mono", "text",
	"row", "spread", "stack", "grid",
	"stats", "stat", "stat-label", "stat-value", "stat-delta", "up", "down",
	"callout",
	"kv", "checklist", "steps", "done", "active", "failed", "skipped",
	"pick", "good", "bad",
]);
const CLASS_TOKEN = /^[a-z][a-z0-9-]*$/;
const MAX_CLASS_TOKENS = 12;
const MAX_TEXT_ATTR = 300;
const MAX_SPAN = 50;

/** Text inside these is never turned into a task or PR link: it is code, or already a link. */
const NO_REFS = new Set(["a", "code", "kbd", "pre"]);
/** Whitespace between rows is a text node to the parser, and invalid as a React child of these. */
const NO_WHITESPACE = new Set(["table", "thead", "tbody", "tfoot", "tr"]);

export type BlockAttrs = {
	className?: string;
	title?: string;
	"aria-label"?: string;
	dir?: "ltr" | "rtl" | "auto";
	href?: string;
	start?: number;
	colSpan?: number;
	rowSpan?: number;
	scope?: "row" | "col" | "rowgroup" | "colgroup";
	value?: number;
	max?: number;
	open?: boolean;
};

export type BlockNode =
	| { kind: "text"; text: string }
	| { kind: "ref"; ref: TaskPrRef }
	| { kind: "element"; tag: BlockTag; attrs: BlockAttrs; children: BlockNode[] };

export type SanitizedBlock =
	| { ok: true; nodes: BlockNode[]; stripped: number }
	| { ok: false; reason: "too-large" | "empty" };

interface P5Node {
	nodeName: string;
	tagName?: string;
	value?: string;
	namespaceURI?: string;
	attrs?: { name: string; value: string; prefix?: string }[];
	childNodes?: P5Node[];
}

const HTML_NS = "http://www.w3.org/1999/xhtml";

class TooLarge extends Error {}

function int(value: string, min: number, max: number): number | undefined {
	if (!/^\s*\d{1,6}\s*$/.test(value)) return undefined;
	const n = Number.parseInt(value, 10);
	return n >= min && n <= max ? n : undefined;
}

function finite(value: string): number | undefined {
	if (!/^\s*\d{1,12}(\.\d{1,6})?\s*$/.test(value)) return undefined;
	const n = Number(value);
	return Number.isFinite(n) && n >= 0 ? n : undefined;
}

/** `http:`, `https:` and `mailto:` after URL parsing, which also folds the tabs, newlines and entities tricks hide in. */
export function blockHref(raw: string): string | undefined {
	try {
		const url = new URL(raw.trim());
		return url.protocol === "http:" || url.protocol === "https:" || url.protocol === "mailto:" ? url.href : undefined;
	} catch {
		return undefined;
	}
}

export function blockClassName(raw: string): string | undefined {
	const kept = [...new Set(raw.split(/[\t\n\f\r ]+/).filter((token) => CLASS_TOKEN.test(token) && BLOCK_CLASSES.has(token)))];
	return kept.length > 0 ? kept.slice(0, MAX_CLASS_TOKENS).join(" ") : undefined;
}

function textAttr(value: string): string | undefined {
	const text = value.trim();
	return text ? text.slice(0, MAX_TEXT_ATTR) : undefined;
}

/** The attributes a tag keeps; counts every one it drops. */
function keepAttrs(tag: BlockTag, attrs: P5Node["attrs"], drop: () => void): BlockAttrs {
	const out: BlockAttrs = {};
	for (const { name, value, prefix } of attrs ?? []) {
		const kept = (() => {
			if (prefix) return false;
			switch (name) {
				case "class":
					return (out.className = blockClassName(value)) !== undefined;
				case "title":
					return (out.title = textAttr(value)) !== undefined;
				case "aria-label":
					return (out["aria-label"] = textAttr(value)) !== undefined;
				case "dir": {
					const dir = value.trim().toLowerCase();
					if (dir !== "ltr" && dir !== "rtl" && dir !== "auto") return false;
					out.dir = dir;
					return true;
				}
				case "href":
					return tag === "a" && (out.href = blockHref(value)) !== undefined;
				case "start":
					return tag === "ol" && (out.start = int(value, 0, 1_000_000)) !== undefined;
				case "colspan":
					return (tag === "td" || tag === "th") && (out.colSpan = int(value, 1, MAX_SPAN)) !== undefined;
				case "rowspan":
					return (tag === "td" || tag === "th") && (out.rowSpan = int(value, 1, MAX_SPAN)) !== undefined;
				case "scope": {
					const scope = value.trim().toLowerCase();
					if (tag !== "th" || (scope !== "row" && scope !== "col" && scope !== "rowgroup" && scope !== "colgroup")) return false;
					out.scope = scope;
					return true;
				}
				case "value":
					return tag === "progress" && (out.value = finite(value)) !== undefined;
				case "max":
					return tag === "progress" && (out.max = finite(value)) !== undefined;
				case "open":
					return tag === "details" && (out.open = true);
				default:
					return false;
			}
		})();
		if (!kept) drop();
	}
	if (out.max === 0) delete out.max;
	for (const key of Object.keys(out) as (keyof BlockAttrs)[]) if (out[key] === undefined) delete out[key];
	return out;
}

function splitRefs(text: string): BlockNode[] {
	const matches = findRefsInText(text);
	if (matches.length === 0) return [{ kind: "text", text }];
	const out: BlockNode[] = [];
	let cursor = 0;
	for (const match of matches) {
		if (match.start > cursor) out.push({ kind: "text", text: text.slice(cursor, match.start) });
		out.push({ kind: "ref", ref: match.ref });
		cursor = match.end;
	}
	if (cursor < text.length) out.push({ kind: "text", text: text.slice(cursor) });
	return out;
}

/** Parse and keep only the allowlist. A block too big to be a glance, or empty once cleaned, is refused. */
export function sanitizeBlock(source: string): SanitizedBlock {
	if (source.length > MAX_BLOCK_SOURCE_CHARS) return { ok: false, reason: "too-large" };
	const fragment = parseFragment(source) as unknown as P5Node;
	let elements = 0;
	let stripped = 0;
	const drop = () => void stripped++;

	const walk = (nodes: P5Node[] | undefined, depth: number, refs: boolean, parent?: BlockTag): BlockNode[] => {
		const out: BlockNode[] = [];
		for (const node of nodes ?? []) {
			if (node.nodeName === "#text") {
				const text = node.value ?? "";
				if (parent && NO_WHITESPACE.has(parent) && !text.trim()) continue;
				if (text) out.push(...(refs ? splitRefs(text) : [{ kind: "text" as const, text }]));
				continue;
			}
			if (!node.tagName) {
				if (node.nodeName !== "#comment" && node.nodeName !== "#documentType") drop();
				continue;
			}
			if (++elements > MAX_BLOCK_ELEMENTS || depth > MAX_BLOCK_DEPTH) throw new TooLarge();
			const name = node.tagName.toLowerCase();
			if (node.namespaceURI !== HTML_NS || DROPPED_WITH_CONTENT.has(name)) {
				drop();
				continue;
			}
			// `<seq:12>` parses as an element named `seq:12`: the canonical ref spelling, so it reads as one.
			const asRef = parseRefUri(name);
			if (asRef && !(node.attrs?.length)) {
				out.push(refs ? { kind: "ref", ref: asRef } : { kind: "text", text: `<${name}>` });
				out.push(...walk(node.childNodes, depth + 1, refs));
				continue;
			}
			const tag = RENAMED[name] ?? (KEPT.has(name) ? (name as BlockTag) : null);
			if (!tag) {
				drop();
				out.push(...walk(node.childNodes, depth + 1, refs));
				continue;
			}
			const attrs = keepAttrs(tag, node.attrs, drop);
			if (tag === "a" && !attrs.href) {
				out.push(...walk(node.childNodes, depth + 1, refs));
				continue;
			}
			out.push({ kind: "element", tag, attrs, children: walk(node.childNodes, depth + 1, refs && !NO_REFS.has(tag), tag) });
		}
		return out;
	};

	let nodes: BlockNode[];
	try {
		nodes = walk(fragment.childNodes, 1, true);
	} catch (err) {
		if (err instanceof TooLarge) return { ok: false, reason: "too-large" };
		throw err;
	}
	return hasContent(nodes) ? { ok: true, nodes, stripped } : { ok: false, reason: "empty" };
}

function hasContent(nodes: BlockNode[]): boolean {
	return nodes.some((node) => node.kind === "ref" || (node.kind === "text" ? node.text.trim() !== "" : node.tag === "hr" || node.tag === "progress" || hasContent(node.children)));
}
