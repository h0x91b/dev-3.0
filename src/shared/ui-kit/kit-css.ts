// Builds the app's copy of the UI kit from the artifact starter's app.css: the
// marked control regions only, every selector scoped to `.dev3-ui` and what it contains.
// `:where()` adds zero specificity, so the kit keeps the starter's own cascade.

export const KIT_REGION_START = "/* @dev3-ui-kit:start */";
export const KIT_REGION_END = "/* @dev3-ui-kit:end */";
export const KIT_SCOPE = ":where(.dev3-ui)";

// Conditional blocks hold rules and are scoped inside; the verbatim ones hold no selectors.
// Anything else is refused, so a new at-rule cannot leak a global rule into the app.
const RECURSE_AT_RULES = new Set(["media", "supports", "container", "layer", "starting-style", "scope"]);
const VERBATIM_AT_RULES = new Set(["keyframes", "-webkit-keyframes", "font-face", "property", "counter-style"]);
const STATEMENT_AT_RULES = new Set(["layer"]);
const DOCUMENT_SELECTOR = /:root\b|(^|[\s>+~(,])(html|body)(?![\w-])/;
// The kit reads the theme through tokens: a rule keyed on the app's theme attribute would sit
// under `.dev3-ui` and never match, since the attribute is on <html>.
const THEME_SELECTOR = /\[data-(theme|palette)\b/;
const LEGACY_PSEUDO_ELEMENT = /^:(before|after|first-line|first-letter)(?![\w-])/;

export function extractKitRegions(css: string): string {
	const regions: string[] = [];
	let from = 0;
	for (;;) {
		const start = css.indexOf(KIT_REGION_START, from);
		const strayEnd = css.indexOf(KIT_REGION_END, from);
		if (start === -1) {
			if (strayEnd !== -1) throw new Error("ui kit: region end without a start");
			break;
		}
		if (strayEnd !== -1 && strayEnd < start) throw new Error("ui kit: region end without a start");
		const end = css.indexOf(KIT_REGION_END, start + KIT_REGION_START.length);
		if (end === -1) throw new Error("ui kit: region start without an end");
		const body = css.slice(start + KIT_REGION_START.length, end);
		if (body.includes(KIT_REGION_START)) throw new Error("ui kit: nested region start");
		regions.push(body);
		from = end + KIT_REGION_END.length;
	}
	if (regions.length === 0) throw new Error("ui kit: app.css has no @dev3-ui-kit region");
	return regions.join("\n");
}

function stripComments(css: string): string {
	let out = "";
	for (let i = 0; i < css.length; i++) {
		const ch = css[i];
		if (ch === '"' || ch === "'") {
			const close = css.indexOf(ch, i + 1);
			if (close === -1) throw new Error("ui kit: unterminated string");
			out += css.slice(i, close + 1);
			i = close;
		} else if (ch === "/" && css[i + 1] === "*") {
			const close = css.indexOf("*/", i + 2);
			if (close === -1) throw new Error("ui kit: unterminated comment");
			i = close + 1;
		} else out += ch;
	}
	return out;
}

/** Index of the next `stop` char at nesting depth 0, skipping strings, parens and brackets. */
function scanTo(css: string, from: number, stops: string): number {
	let depth = 0;
	for (let i = from; i < css.length; i++) {
		const ch = css[i];
		if (ch === '"' || ch === "'") {
			const close = css.indexOf(ch, i + 1);
			if (close === -1) throw new Error("ui kit: unterminated string");
			i = close;
		} else if (ch === "(" || ch === "[") depth++;
		else if (ch === ")" || ch === "]") depth--;
		else if (depth === 0 && stops.includes(ch)) return i;
	}
	return -1;
}

function matchingBrace(css: string, open: number): number {
	let depth = 0;
	for (let i = open; i < css.length; i++) {
		const ch = css[i];
		if (ch === '"' || ch === "'") {
			const close = css.indexOf(ch, i + 1);
			if (close === -1) throw new Error("ui kit: unterminated string");
			i = close;
		} else if (ch === "{") depth++;
		else if (ch === "}" && --depth === 0) return i;
	}
	throw new Error("ui kit: unbalanced braces");
}

function splitSelectors(prelude: string): string[] {
	const parts: string[] = [];
	let from = 0;
	for (;;) {
		const comma = scanTo(prelude, from, ",");
		parts.push(prelude.slice(from, comma === -1 ? undefined : comma).trim());
		if (comma === -1) return parts.filter(Boolean);
		from = comma + 1;
	}
}

/** The selector with the scope joined to its first compound: the `.dev3-ui` element may be the control itself. */
function selfScoped(selector: string, scope: string): string {
	let depth = 0;
	let end = selector.length;
	let pseudoElement = -1;
	for (let i = 0; i < selector.length; i++) {
		const ch = selector[i];
		if (ch === "(" || ch === "[") depth++;
		else if (ch === ")" || ch === "]") depth--;
		else if (depth === 0 && (/\s/.test(ch) || ch === ">" || ch === "+" || ch === "~")) {
			end = i;
			break;
		} else if (depth === 0 && ch === ":" && pseudoElement === -1 && (selector[i + 1] === ":" || LEGACY_PSEUDO_ELEMENT.test(selector.slice(i)))) {
			pseudoElement = i;
		}
	}
	const at = pseudoElement === -1 ? end : pseudoElement;
	return `${selector.slice(0, at)}${scope}${selector.slice(at)}`;
}

function scopeSelector(selector: string, scope: string): string {
	if (DOCUMENT_SELECTOR.test(selector)) {
		throw new Error(`ui kit: a kit region may not style the document (${selector})`);
	}
	if (THEME_SELECTOR.test(selector)) {
		throw new Error(`ui kit: a kit region reads the theme through tokens, not [data-theme] (${selector})`);
	}
	return `${scope} ${selector}, ${selfScoped(selector, scope)}`;
}

function atRuleName(prelude: string): string {
	return /^@([\w-]+)/.exec(prelude)?.[1] ?? "";
}

export function scopeCss(css: string, scope: string = KIT_SCOPE): string {
	const source = stripComments(css);
	const out: string[] = [];
	let i = 0;
	while (i < source.length) {
		while (i < source.length && /\s/.test(source[i])) i++;
		if (i >= source.length) break;
		const stop = scanTo(source, i, "{;}");
		if (stop === -1) throw new Error("ui kit: trailing text outside a rule");
		if (source[stop] === "}") throw new Error("ui kit: unbalanced braces");
		const prelude = source.slice(i, stop).trim().replace(/\s+/g, " ");
		if (source[stop] === ";") {
			if (!prelude.startsWith("@")) throw new Error(`ui kit: stray declaration (${prelude})`);
			if (!STATEMENT_AT_RULES.has(atRuleName(prelude))) throw new Error(`ui kit: ${prelude} is not allowed in a kit region`);
			out.push(`${prelude};`);
			i = stop + 1;
			continue;
		}
		const close = matchingBrace(source, stop);
		const body = source.slice(stop + 1, close);
		if (prelude.startsWith("@")) {
			const name = atRuleName(prelude);
			if (RECURSE_AT_RULES.has(name)) out.push(`${prelude} {\n${scopeCss(body, scope)}\n}`);
			else if (VERBATIM_AT_RULES.has(name)) out.push(`${prelude} {${body}}`);
			else throw new Error(`ui kit: @${name} is not allowed in a kit region`);
		} else {
			const selectors = splitSelectors(prelude).map((s) => scopeSelector(s, scope));
			out.push(`${selectors.join(", ")} {${body.replace(/\s+/g, " ").replace(/ $/, "")} }`);
		}
		i = close + 1;
	}
	return out.join("\n");
}

export function buildKitCss(appCss: string): string {
	return scopeCss(extractKitRegions(appCss));
}

/** Every `--dev3-*` custom property the given CSS reads through `var()`. */
export function readKitTokens(css: string): string[] {
	return [...new Set([...css.matchAll(/var\(\s*(--dev3-[\w-]+)/g)].map((m) => m[1]))].sort();
}
