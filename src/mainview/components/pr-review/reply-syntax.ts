import { highlighter } from "@git-diff-view/core";
import type { CodeHighlighterPlugin, HighlightOptions } from "streamdown";
import { SYNTAX_MAX_CHARS, SYNTAX_MAX_LINE_CHARS, SYNTAX_MAX_LINES } from "../file-preview-syntax";

type HighlightResult = NonNullable<ReturnType<CodeHighlighterPlugin["highlight"]>>;
type Token = HighlightResult["tokens"][number][number];

interface HastNode {
	type: string;
	value?: string;
	properties?: { className?: unknown };
	children?: HastNode[];
}

/**
 * One colour per role, from the theme's `--syntax-*` tokens; anything unlisted keeps the code's own ink. Restrained
 * like the mockup: `hljs-attr` stays ink, since highlight.js gives it to TS parameter names and object keys alike.
 */
const ROLE_OF_CLASS: Record<string, string> = {
	"hljs-keyword": "keyword",
	"hljs-selector-tag": "keyword",
	"hljs-doctag": "keyword",
	"hljs-template-tag": "keyword",
	"hljs-string": "string",
	"hljs-regexp": "string",
	"hljs-link": "string",
	"hljs-selector-attr": "string",
	"hljs-selector-pseudo": "string",
	"hljs-comment": "comment",
	"hljs-quote": "comment",
	"hljs-number": "number",
	"hljs-literal": "number",
	"hljs-symbol": "number",
	"hljs-bullet": "number",
	"hljs-title": "function",
	"hljs-section": "function",
	"hljs-name": "function",
	"hljs-type": "type",
	"hljs-built_in": "type",
	"hljs-meta": "type",
	"class_": "type",
	"hljs-addition": "addition",
	"hljs-deletion": "deletion",
};

const COLOR_OF_ROLE: Record<string, string> = {
	keyword: "rgb(var(--syntax-keyword))",
	string: "rgb(var(--syntax-string))",
	comment: "rgb(var(--syntax-comment))",
	number: "rgb(var(--syntax-number))",
	function: "rgb(var(--syntax-function))",
	type: "rgb(var(--syntax-type))",
	addition: "rgb(var(--success-strong))",
	deletion: "rgb(var(--danger-strong))",
};

function classesOf(node: HastNode): string[] {
	const names = node.properties?.className;
	return Array.isArray(names) ? names.map(String) : [];
}

/** The innermost highlighted ancestor decides: a title inside a class is a type, a keyword inside meta a keyword. */
function roleOf(stack: string[][]): string | undefined {
	for (let i = stack.length - 1; i >= 0; i--) {
		const classes = stack[i];
		const role = classes.includes("class_") ? "type" : classes.map((name) => ROLE_OF_CLASS[name]).find(Boolean);
		if (role) return role;
	}
	return undefined;
}

/** Lowlight's tree as Streamdown's token lines, split on newlines inside any run. */
export function tokenLines(root: HastNode): Token[][] {
	const lines: Token[][] = [[]];
	const walk = (node: HastNode, stack: string[][]) => {
		if (node.type === "text") {
			const role = roleOf(stack);
			const color = role ? COLOR_OF_ROLE[role] : undefined;
			(node.value ?? "").split("\n").forEach((content, index) => {
				if (index > 0) lines.push([]);
				if (content) lines[lines.length - 1].push(color ? { content, color } : { content });
			});
			return;
		}
		const next = node.type === "element" ? [...stack, classesOf(node)] : stack;
		node.children?.forEach((child) => walk(child, next));
	};
	walk(root, []);
	return lines;
}

function tooBig(code: string): boolean {
	if (code.length > SYNTAX_MAX_CHARS) return true;
	const lines = code.split("\n");
	return lines.length > SYNTAX_MAX_LINES || lines.some((line) => line.length > SYNTAX_MAX_LINE_CHARS);
}

/** Uncoloured lines. Streamdown keeps its last result while the plugin returns null, so a streamed block would freeze. */
export function plainLines(code: string): HighlightResult {
	return { tokens: code.split("\n").map((line) => (line ? [{ content: line }] : [])) };
}

// Bounded by the code it holds, not by entries: a streamed block passes through as hundreds of growing prefixes.
const CACHE_CHARS = 256 * 1024;
const cache = new Map<string, { result: HighlightResult; chars: number }>();
let cachedChars = 0;

function remember(key: string, result: HighlightResult, chars: number): void {
	if (chars > CACHE_CHARS / 4) return;
	cache.set(key, { result, chars });
	cachedChars += chars;
	for (const [oldest, entry] of cache) {
		if (cachedChars <= CACHE_CHARS) break;
		cache.delete(oldest);
		cachedChars -= entry.chars;
	}
}

/** How much code the cache holds, in characters. */
export function cachedSyntaxChars(): number {
	return cachedChars;
}

export function highlightSync({ code, language }: Pick<HighlightOptions, "code" | "language">): HighlightResult {
	const lang = String(language).toLowerCase();
	if (!lang || !highlighter.hasRegisteredCurrentLang(lang) || tooBig(code)) return plainLines(code);
	const key = `${lang}\u0000${code}`;
	const hit = cache.get(key);
	if (hit) return hit.result;
	try {
		const root = highlighter.getAST(code, undefined, lang) as HastNode | undefined;
		if (!root) return plainLines(code);
		const result: HighlightResult = { tokens: tokenLines(root) };
		remember(key, result, code.length);
		return result;
	} catch {
		return plainLines(code);
	}
}

// A streamed block grows a chunk at a time. Past this size, re-highlighting all of it on every chunk janks the
// stream (review 2725 W1: ~90 ms a pass at 2000 lines), so new lines show plain and colour in at most every THROTTLE_MS.
const SYNC_CHARS = 4 * 1024;
const THROTTLE_MS = 200;
let latest: { lang: string; code: string; result: HighlightResult } | null = null;
let pending: { code: string; language: HighlightOptions["language"]; done: (result: HighlightResult) => void } | null = null;
let timer: ReturnType<typeof setTimeout> | null = null;

function highlightAndKeep(code: string, language: HighlightOptions["language"]): HighlightResult {
	const result = highlightSync({ code, language });
	latest = { lang: String(language).toLowerCase(), code, result };
	return result;
}

/** The last highlighted prefix's complete lines, coloured, then everything after them plain. */
function extendPlain(prefix: { code: string; result: HighlightResult }, code: string): HighlightResult {
	const kept = prefix.code.split("\n").length - 1;
	return { tokens: [...prefix.result.tokens.slice(0, kept), ...plainLines(code.split("\n").slice(kept).join("\n")).tokens] };
}

function colourLater(code: string, language: HighlightOptions["language"], done: (result: HighlightResult) => void): void {
	pending = { code, language, done };
	if (timer) return;
	timer = setTimeout(() => {
		timer = null;
		const next = pending;
		pending = null;
		if (next) next.done(highlightAndKeep(next.code, next.language));
	}, THROTTLE_MS);
}

export function highlightReply(
	{ code, language }: Pick<HighlightOptions, "code" | "language">,
	done?: (result: HighlightResult) => void,
): HighlightResult {
	const lang = String(language).toLowerCase();
	const prefix = latest?.lang === lang && latest.code !== "" && code.startsWith(latest.code) ? latest : null;
	if (!prefix || prefix.code === code || code.length <= SYNC_CHARS || !done || cache.has(`${lang}\u0000${code}`)) {
		return highlightAndKeep(code, language);
	}
	colourLater(code, language, done);
	return extendPlain(prefix, code);
}

/**
 * Streamdown's code highlighter for an agent's reply, on the highlight.js engine the diff viewer already ships:
 * no extra download, synchronous, so a block never waits on a grammar. Colours are the theme's tokens, never hex.
 * An unknown language, or a block past the file preview's size caps, comes back as plain lines, never null.
 * `name` must read "shiki": the plugin type fixes it, whatever the engine.
 */
export const replyCodeHighlighter: CodeHighlighterPlugin = {
	name: "shiki",
	type: "code-highlighter",
	getSupportedLanguages: () => highlighter.getHighlighterEngine().listLanguages() as ReturnType<CodeHighlighterPlugin["getSupportedLanguages"]>,
	getThemes: () => ["github-light", "github-dark"],
	supportsLanguage: (language) => highlighter.hasRegisteredCurrentLang(String(language).toLowerCase()),
	highlight: (options, done) => highlightReply(options, done),
};

/** Forget the streaming state between tests. */
export function resetReplyHighlighter(): void {
	if (timer) clearTimeout(timer);
	timer = null;
	pending = null;
	latest = null;
}
