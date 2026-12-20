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

const CACHE_LIMIT = 200;
const cache = new Map<string, HighlightResult>();

function highlightSync({ code, language }: Pick<HighlightOptions, "code" | "language">): HighlightResult | null {
	const lang = String(language).toLowerCase();
	if (!lang || !highlighter.hasRegisteredCurrentLang(lang) || tooBig(code)) return null;
	const key = `${lang}\u0000${code}`;
	const hit = cache.get(key);
	if (hit) return hit;
	try {
		const root = highlighter.getAST(code, undefined, lang) as HastNode | undefined;
		if (!root) return null;
		const result: HighlightResult = { tokens: tokenLines(root) };
		if (cache.size >= CACHE_LIMIT) cache.delete(cache.keys().next().value as string);
		cache.set(key, result);
		return result;
	} catch {
		return null;
	}
}

/**
 * Streamdown's code highlighter for an agent's reply, on the highlight.js engine the diff viewer already ships:
 * no extra download, synchronous, so a block never waits on a grammar. Colours are the theme's tokens, never hex.
 * An unknown language, or a block past the file preview's size caps, stays plain.
 */
export const replyCodeHighlighter: CodeHighlighterPlugin = {
	name: "shiki",
	type: "code-highlighter",
	getSupportedLanguages: () => [],
	getThemes: () => ["github-light", "github-dark"],
	supportsLanguage: (language) => highlighter.hasRegisteredCurrentLang(String(language).toLowerCase()),
	highlight: (options) => highlightSync(options),
};
