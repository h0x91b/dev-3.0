/**
 * The allowlist behind a ```dev3 block in a harness reply: HTML the agent wrote becomes a plain tree of kept
 * nodes, which React then builds. Nothing is serialized and parsed again and nothing reaches `innerHTML`, so a
 * node is exactly what parse5 (the spec HTML parser) saw. See `decisions/2026/12/20/harness-inline-ui-blocks.md`.
 */
import { parseFragment } from "parse5";
import { findRefsInText, parseRefUri, type TaskPrRef } from "../../../shared/task-refs";
import { parseSettingsRefUri } from "../../settings-refs";
import { mediaKindOf, type MediaKind } from "../../../shared/inline-media-source";

export const MAX_BLOCK_SOURCE_CHARS = 24_000;
export const MAX_BLOCK_ELEMENTS = 2_000;
export const MAX_BLOCK_DEPTH = 32;
export const MAX_BLOCK_MEDIA = 24;
export const MAX_BLOCK_EXTENSIONS = 4;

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
	"row", "spread", "stack", "grid", "group", "pair", "wide",
	"stats", "stat", "stat-label", "stat-value", "stat-delta", "up", "down",
	"callout",
	"kv", "checklist", "steps", "done", "active", "failed", "skipped",
	"pick", "good", "bad",
]);
const CLASS_TOKEN = /^[a-z][a-z0-9-]*$/;
const MAX_CLASS_TOKENS = 12;
const MAX_TEXT_ATTR = 300;
const MAX_SPAN = 50;
const MAX_MEDIA_SRC = 8_192;
const MAX_EXTENSION_PATH = 4_096;

/** Text inside these is never turned into a task or PR link: it is code, or already a link. */
const NO_REFS = new Set(["a", "code", "kbd", "pre"]);
/** Whitespace between rows is a text node to the parser, and invalid as a React child of these. */
const NO_WHITESPACE = new Set(["table", "thead", "tbody", "tfoot", "tr"]);
/** Kept only under a `table`: parse5's fragment parsing lets a bare `<tr>` through, and React rejects it in a `div`. */
const TABLE_PARTS = new Set(["caption", "thead", "tbody", "tfoot", "tr", "th", "td"]);
/** Classes that draw a chip (as `kbd` does by tag). A link inside one would read as a button, so it loses its href. */
const CHIP_CLASSES = ["pill", "status", "dot"];
/** Bidi embedding and isolate controls: they let text display in an order that is not the one it has. */
const BIDI_CONTROLS = /[\u202A-\u202E\u2066-\u2069]/g;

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

/** `<media>`: a file by address. Where it may load from is decided when it is drawn (`mediaSource`). */
export interface BlockMedia {
	src: string;
	alt?: string;
	type?: MediaKind;
}

export type BlockNode =
	| { kind: "text"; text: string }
	| { kind: "media"; media: BlockMedia }
	| { kind: "ref"; ref: TaskPrRef }
	| { kind: "settings"; name: string }
	| { kind: "extension"; path: string }
	| { kind: "element"; tag: BlockTag; attrs: BlockAttrs; children: BlockNode[]; linkHost?: string };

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

interface WalkContext {
	depth: number;
	refs: boolean;
	parent?: BlockTag;
	inTable: boolean;
	/** Inside a link or a `summary`: the clickable tags, which must never look like a button. */
	inControl: boolean;
	inChip: boolean;
}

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

/**
 * `http:` and `https:` only, after URL parsing (which folds the tabs, newlines and entities tricks hide in), and
 * without userinfo: `https://github.com@evil.example/` goes to evil.example and now says so.
 */
export function blockHref(raw: string): string | undefined {
	try {
		const url = new URL(raw.trim());
		if (url.protocol !== "http:" && url.protocol !== "https:") return undefined;
		url.username = "";
		url.password = "";
		return url.href;
	} catch {
		return undefined;
	}
}

const bareHost = (host: string) => host.toLowerCase().replace(/^www\./, "");

/**
 * Whether a link's text spells the href's own ASCII hostname, literally. Never parsed through `new URL`: that maps a
 * Cyrillic `gіthub.com` onto the href's punycode and would call the lookalike a match. Userinfo-shaped text never matches.
 */
function textNamesHost(text: string, host: string): boolean {
	const trimmed = text.trim().toLowerCase();
	if (!trimmed || /\s/.test(trimmed)) return false;
	const authority = trimmed.replace(/^[a-z][a-z0-9+.-]*:\/\//, "").split(/[/?#]/)[0];
	return bareHost(authority.replace(/:\d+$/, "")) === bareHost(host);
}

/** The destination shown after a link: always for an IDN host, otherwise unless its text already names that host. */
export function linkHostHint(href: string, text: string): string | undefined {
	const host = new URL(href).hostname;
	if (host.split(".").some((label) => label.startsWith("xn--"))) return host;
	return textNamesHost(text, host) ? undefined : host;
}

const textOf = (nodes: BlockNode[]): string =>
	nodes.map((node) => (node.kind === "text" ? node.text : node.kind === "element" ? textOf(node.children) : "")).join("");

export function blockClassName(raw: string): string | undefined {
	const kept = [...new Set(raw.split(/[\t\n\f\r ]+/).filter((token) => CLASS_TOKEN.test(token) && BLOCK_CLASSES.has(token)))];
	return kept.length > 0 ? kept.slice(0, MAX_CLASS_TOKENS).join(" ") : undefined;
}

function textAttr(value: string): string | undefined {
	const text = value.replace(BIDI_CONTROLS, "").trim();
	return text ? text.slice(0, MAX_TEXT_ATTR) : undefined;
}

/** The attributes a tag keeps; counts every one it drops. A link or summary, and anything inside one, never carries a class. */
function keepAttrs(tag: BlockTag, attrs: P5Node["attrs"], drop: () => void, classless: boolean): BlockAttrs {
	const out: BlockAttrs = {};
	for (const { name, value, prefix } of attrs ?? []) {
		const kept = (() => {
			if (prefix) return false;
			switch (name) {
				case "class":
					return !classless && (out.className = blockClassName(value)) !== undefined;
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

function keepMedia(attrs: P5Node["attrs"], drop: () => void): BlockMedia | null {
	const media: BlockMedia = { src: "" };
	for (const { name, value, prefix } of attrs ?? []) {
		if (!prefix && name === "src" && value.trim().length <= MAX_MEDIA_SRC) media.src = value.trim();
		else if (!prefix && name === "alt") media.alt = textAttr(value);
		else if (!prefix && name === "type" && mediaKindOf(value.trim().toLowerCase())) media.type = mediaKindOf(value.trim().toLowerCase());
		else drop();
	}
	return media.src ? media : null;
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
	let mediaCount = 0;
	let extensionCount = 0;
	const drop = () => void stripped++;

	const walk = (nodes: P5Node[] | undefined, at: WalkContext): BlockNode[] => {
		const out: BlockNode[] = [];
		const pushRef = (ref: TaskPrRef) => {
			if (++elements > MAX_BLOCK_ELEMENTS) throw new TooLarge();
			out.push({ kind: "ref", ref });
		};
		const inner: WalkContext = { ...at, depth: at.depth + 1 };
		for (const node of nodes ?? []) {
			if (node.nodeName === "#text") {
				const text = (node.value ?? "").replace(BIDI_CONTROLS, "");
				if (!text || (at.parent && NO_WHITESPACE.has(at.parent) && !text.trim())) continue;
				for (const piece of at.refs ? splitRefs(text) : [{ kind: "text" as const, text }]) {
					if (piece.kind === "ref") pushRef(piece.ref);
					else out.push(piece);
				}
				continue;
			}
			if (!node.tagName) {
				if (node.nodeName !== "#comment" && node.nodeName !== "#documentType") drop();
				continue;
			}
			if (++elements > MAX_BLOCK_ELEMENTS || at.depth > MAX_BLOCK_DEPTH) throw new TooLarge();
			const name = node.tagName.toLowerCase();
			if (node.namespaceURI !== HTML_NS || DROPPED_WITH_CONTENT.has(name)) {
				drop();
				continue;
			}
			// `<seq:12>` parses as an element named `seq:12`: the canonical ref spelling, so it reads as one.
			const asRef = parseRefUri(name);
			if (asRef && !(node.attrs?.length)) {
				if (at.refs) pushRef(asRef);
				else out.push({ kind: "text", text: `<${name}>` });
				out.push(...walk(node.childNodes, inner));
				continue;
			}
			// `<settings:accounts>` parses the same way. Its attributes and what follows it never become its label.
			const settings = parseSettingsRefUri(name);
			if (settings) {
				if (at.refs) out.push({ kind: "settings", name: settings });
				else out.push({ kind: "text", text: `<${name}>` });
				out.push(...walk(node.childNodes, inner));
				continue;
			}
			// HTML knows no void element of this name, so what follows `<media />` parses as its children: they are its siblings.
			if (name === "media") {
				const media = at.inControl || at.inChip ? null : keepMedia(node.attrs, drop);
				if (!media) drop();
				else if (++mediaCount > MAX_BLOCK_MEDIA) throw new TooLarge();
				else out.push({ kind: "media", media });
				out.push(...walk(node.childNodes, at));
				continue;
			}
			// Names a folder and nothing else: what stands on the card is dev3's.
			if (name === "extension") {
				const path = node.attrs?.find((attr) => !attr.prefix && attr.name === "path")?.value.trim();
				if ((node.attrs?.length ?? 0) > (path ? 1 : 0)) drop();
				if (!path || path.length > MAX_EXTENSION_PATH || at.inControl || at.inChip) drop();
				else if (++extensionCount > MAX_BLOCK_EXTENSIONS) throw new TooLarge();
				else out.push({ kind: "extension", path });
				out.push(...walk(node.childNodes, at));
				continue;
			}
			const tag = RENAMED[name] ?? (KEPT.has(name) ? (name as BlockTag) : null);
			if (!tag || (TABLE_PARTS.has(tag) && !at.inTable)) {
				drop();
				out.push(...walk(node.childNodes, inner));
				continue;
			}
			const control = tag === "a" || tag === "summary";
			// A key cap reads as a button, and a disclosure hides text a link's host hint reads or toggles like one:
			// neither inside a clickable tag, and no disclosure inside a chip.
			const disclosure = tag === "details" || tag === "summary";
			if (((tag === "kbd" || disclosure) && at.inControl) || (disclosure && at.inChip)) {
				drop();
				out.push(...walk(node.childNodes, inner));
				continue;
			}
			const attrs = keepAttrs(tag, node.attrs, drop, at.inControl || control);
			if (tag === "a" && (!attrs.href || at.inChip)) {
				if (attrs.href) drop();
				out.push(...walk(node.childNodes, inner));
				continue;
			}
			const tokens = attrs.className?.split(" ") ?? [];
			const children = walk(node.childNodes, {
				depth: at.depth + 1,
				refs: at.refs && !NO_REFS.has(tag),
				parent: tag,
				inTable: tag === "table" || (TABLE_PARTS.has(tag) && at.inTable),
				inControl: at.inControl || control,
				inChip: at.inChip || tag === "kbd" || CHIP_CLASSES.some((chip) => tokens.includes(chip)),
			});
			const element: BlockNode = { kind: "element", tag, attrs, children };
			if (tag === "a" && attrs.href) {
				const host = linkHostHint(attrs.href, textOf(children));
				if (host) element.linkHost = host;
			}
			out.push(element);
		}
		return out;
	};

	let nodes: BlockNode[];
	try {
		nodes = walk(fragment.childNodes, { depth: 1, refs: true, inTable: false, inControl: false, inChip: false });
	} catch (err) {
		if (err instanceof TooLarge) return { ok: false, reason: "too-large" };
		throw err;
	}
	return hasContent(nodes) ? { ok: true, nodes, stripped } : { ok: false, reason: "empty" };
}

function hasContent(nodes: BlockNode[]): boolean {
	return nodes.some((node) => node.kind === "ref" || node.kind === "settings" || node.kind === "extension" || node.kind === "media" || (node.kind === "text" ? node.text.trim() !== "" : node.tag === "hr" || node.tag === "progress" || hasContent(node.children)));
}
