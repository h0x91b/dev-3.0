/**
 * Mermaid's SVG, made safe to put into the app's own document. It is parsed in an inert DOMParser document (nothing
 * there loads or runs), walked, and the kept nodes are imported as they are: never serialized and parsed again.
 * Kept: shapes, text, the HTML labels in `foreignObject`, and a stylesheet whose every rule is scoped to this
 * diagram. Removed: anything that loads (images, external `href`, CSS `url()` that is not a `#fragment`, `@import`),
 * runs (`script`, `on*`, SMIL that could rewrite an `href`), navigates (`a` is unwrapped) or takes input.
 */

const DROPPED = new Set([
	"script", "iframe", "frame", "frameset", "object", "embed", "applet", "img", "image", "picture", "video", "audio", "source", "track",
	"link", "meta", "base", "form", "input", "button", "textarea", "select", "option", "noscript", "template", "portal", "dialog",
	"animate", "animatemotion", "animatetransform", "set", "discard", "feimage", "canvas", "math",
]);
const UNWRAPPED = new Set(["a"]);
const LINK_ATTRS = new Set(["href", "xlink:href", "src", "srcset", "action", "formaction", "background", "poster", "data", "ping", "lowsrc", "dynsrc", "cite", "longdesc", "usemap", "manifest"]);

/** CSS as a browser reads it: escapes decoded, comments gone, lower case, no whitespace. */
function folded(value: string): string {
	return value
		.replace(/\\([0-9a-f]{1,6})\s?/gi, (_, hex: string) => String.fromCodePoint(Math.min(parseInt(hex, 16), 0x10ffff) || 0xfffd))
		.replace(/\\(.)/g, "$1")
		.replace(/\/\*[\s\S]*?\*\//g, "")
		.replace(/\s+/g, "")
		.toLowerCase();
}

/** True when CSS (a declaration list, a rule or an attribute) could fetch: any `url()` that is not `url(#…)`. */
export function cssLoads(value: string): boolean {
	const text = folded(value);
	if (/@import|image-set\(|expression\(|javascript:|-moz-binding|behavior:/.test(text)) return true;
	for (const match of text.matchAll(/url\(([^)]*)\)?/g)) {
		if (!match[1].replace(/^['"]/, "").startsWith("#")) return true;
	}
	return false;
}

/** A diagram's stylesheet, rule by rule: kept only when every selector starts at the diagram's own root. */
export function scopeStylesheet(css: string, rootId: string): string {
	if (typeof CSSStyleSheet === "undefined") return "";
	const sheet = new CSSStyleSheet();
	try {
		sheet.replaceSync(css.replace(/@import[^;]*;?/gi, ""));
	} catch {
		return "";
	}
	const root = `#${rootId}`;
	const kept: string[] = [];
	for (const rule of Array.from(sheet.cssRules)) {
		const text = rule.cssText;
		if (cssLoads(text)) continue;
		if (rule instanceof CSSStyleRule) {
			const scoped = rule.selectorText.split(",").every((selector) => {
				const trimmed = selector.trim();
				return trimmed === root || trimmed.startsWith(`${root} `) || trimmed.startsWith(`${root}.`) || trimmed.startsWith(`${root}>`) || trimmed.startsWith(`${root}:`) || trimmed.startsWith(`${root}[`);
			});
			if (scoped) kept.push(text);
		}
		// Anything else goes, `@keyframes` included: its name is global and could restyle the app's own animations.
	}
	return kept.join("\n");
}

function cleanElement(element: Element, rootId: string): void {
	for (const attr of Array.from(element.attributes)) {
		const name = attr.name.toLowerCase();
		const value = attr.value;
		if (name.startsWith("on")) element.removeAttribute(attr.name);
		else if (LINK_ATTRS.has(name) && !value.trim().startsWith("#")) element.removeAttribute(attr.name);
		else if (cssLoads(value)) element.removeAttribute(attr.name);
	}
	if (element.localName === "style") element.textContent = scopeStylesheet(element.textContent ?? "", rootId);
}

function walk(node: Element, rootId: string): void {
	for (const child of Array.from(node.children)) {
		const name = child.localName.toLowerCase();
		if (DROPPED.has(name)) {
			child.remove();
			continue;
		}
		if (name === "use" && !(child.getAttribute("href") ?? child.getAttribute("xlink:href") ?? "#").trim().startsWith("#")) {
			child.remove();
			continue;
		}
		if (UNWRAPPED.has(name)) {
			const doc = child.ownerDocument;
			// An SVG `a` becomes a plain group so its shapes keep their place; an HTML one becomes a span.
			const replacement = child.namespaceURI === "http://www.w3.org/2000/svg" ? doc.createElementNS(child.namespaceURI, "g") : doc.createElement("span");
			for (const attr of Array.from(child.attributes)) {
				if (attr.name === "class" || attr.name === "transform") replacement.setAttribute(attr.name, attr.value);
			}
			while (child.firstChild) replacement.appendChild(child.firstChild);
			child.replaceWith(replacement);
			cleanElement(replacement, rootId);
			walk(replacement, rootId);
			continue;
		}
		cleanElement(child, rootId);
		walk(child, rootId);
	}
}

export interface SafeDiagram {
	svg: SVGSVGElement;
	width: number;
	height: number;
}

/** Gantt asks d3 for ~10 ticks: a week gets 12-hour ticks under a day format, each date twice. Keep the first. */
function quietRepeatedTicks(svg: Element): void {
	for (const grid of Array.from(svg.querySelectorAll("g.grid"))) {
		let previous: string | null = null;
		for (const label of Array.from(grid.querySelectorAll(".tick text"))) {
			if (label.textContent === previous) label.remove();
			else previous = label.textContent;
		}
	}
}

/**
 * Parse `markup` (Mermaid's `render()` output for `rootId`) inertly and return the cleaned `<svg>`, sized from its
 * viewBox, ready to import into the live document. Null when there is no drawable SVG.
 */
export function sanitizeMermaidSvg(markup: string, rootId: string): SafeDiagram | null {
	const doc = new DOMParser().parseFromString(`<!doctype html><html><body>${markup}</body></html>`, "text/html");
	const svg = doc.body.querySelector("svg");
	if (!svg) return null;
	cleanElement(svg, rootId);
	walk(svg, rootId);
	quietRepeatedTicks(svg);
	const box = (svg.getAttribute("viewBox") ?? "").trim().split(/[\s,]+/).map(Number);
	const width = box.length === 4 && box[2] > 0 ? box[2] : parseFloat(svg.getAttribute("width") ?? "") || 0;
	const height = box.length === 4 && box[3] > 0 ? box[3] : parseFloat(svg.getAttribute("height") ?? "") || 0;
	if (!(width > 0 && height > 0)) return null;
	svg.removeAttribute("style");
	svg.setAttribute("width", String(Math.ceil(width)));
	svg.setAttribute("height", String(Math.ceil(height)));
	svg.setAttribute("role", "img");
	return { svg: svg as unknown as SVGSVGElement, width, height };
}
