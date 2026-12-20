import { describe, expect, it } from "vitest";
import { BLOCK_CLASSES, MAX_BLOCK_SOURCE_CHARS, blockClassName, blockHref, sanitizeBlock, type BlockNode } from "../inline-blocks/sanitize";

/** The kept tree, written back as HTML-ish text so a test reads what survives. Never fed to a parser. */
function show(nodes: BlockNode[]): string {
	return nodes
		.map((node) => {
			if (node.kind === "text") return node.text;
			if (node.kind === "ref") return `{${node.ref.kind}:${node.ref.number}}`;
			const attrs = Object.entries(node.attrs)
				.map(([name, value]) => ` ${name}=${JSON.stringify(value)}`)
				.join("");
			return `<${node.tag}${attrs}>${show(node.children)}</${node.tag}>`;
		})
		.join("");
}

function kept(html: string): string {
	const block = sanitizeBlock(html);
	if (!block.ok) throw new Error(`refused: ${block.reason}`);
	return show(block.nodes);
}

/** Every attribute value and text the tree carries, flattened, so a vector can be searched for anywhere. */
function everything(html: string): string {
	const block = sanitizeBlock(html);
	return block.ok ? JSON.stringify(block.nodes) : "";
}

describe("sanitizeBlock: what is kept", () => {
	it("keeps the catalog's structure and classes", () => {
		expect(kept(`<div class="card"><span class="pill success">ok</span><dl class="kv"><dt>A</dt><dd>1</dd></dl></div>`)).toBe(
			`<div className="card"><span className="pill success">ok</span><dl className="kv"><dt>A</dt><dd>1</dd></dl></div>`,
		);
	});

	it("maps outer heading levels onto the calm ones", () => {
		expect(kept("<h1>a</h1><h5>b</h5><h6>c</h6>")).toBe("<h2>a</h2><h4>b</h4><h4>c</h4>");
	});

	it("keeps the typed attributes and refuses out-of-range ones", () => {
		expect(kept(`<ol start="3"><li>x</li></ol>`)).toBe(`<ol start=3><li>x</li></ol>`);
		expect(kept(`<table><tr><td colspan="2" rowspan="999">x</td><th scope="col">h</th></tr></table>`)).toBe(
			`<table><tbody><tr><td colSpan=2>x</td><th scope="col">h</th></tr></tbody></table>`,
		);
		expect(kept(`<progress value="40" max="80"></progress>`)).toBe(`<progress value=40 max=80></progress>`);
		expect(kept(`<progress value="NaN" max="1e999"></progress>`)).toBe(`<progress></progress>`);
		expect(kept(`<details open><summary>s</summary>b</details>`)).toBe(`<details open=true><summary>s</summary>b</details>`);
		expect(kept(`<span dir="rtl" title="t" aria-label="l">x</span>`)).toBe(`<span dir="rtl" title="t" aria-label="l">x</span>`);
	});

	it("drops whitespace between table rows, which React refuses as a child", () => {
		expect(kept("<table>\n  <tr>\n    <td>a</td>\n  </tr>\n</table>")).toBe("<table><tbody><tr><td>a</td></tr></tbody></table>");
	});

	it("turns bare and canonical task and PR refs in text into refs", () => {
		expect(kept("<p>see seq:12 and pr:7, then <seq:40></p>")).toBe("<p>see {task:12} and {pr:7}, then {task:40}</p>");
	});

	it("never turns a ref inside code or a link into a chip, and never reads one from href", () => {
		expect(kept("<code>seq:12</code>")).toBe("<code>seq:12</code>");
		expect(kept(`<a href="https://x.test">seq:3</a>`)).toBe(`<a href="https://x.test/">seq:3</a>`);
		expect(kept(`<a href="seq:12">open</a>`)).toBe("open");
	});

	it("counts what it dropped", () => {
		const block = sanitizeBlock(`<div id="x" class="card fixed" onclick="1"><script>1</script>ok</div>`);
		expect(block.ok && block.stripped).toBe(3);
	});
});

describe("sanitizeBlock: XSS vectors", () => {
	const vectors: [string, string][] = [
		["script element", `<script>alert(1)</script><p>ok</p>`],
		["script with src", `<script src="https://evil.test/x.js"></script><p>ok</p>`],
		["inline handler", `<p onclick="alert(1)" onmouseover="alert(1)">ok</p>`],
		["img onerror", `<img src=x onerror="alert(1)"><p>ok</p>`],
		["svg onload", `<svg onload="alert(1)"><circle r="1"/></svg><p>ok</p>`],
		["svg foreignObject", `<svg><foreignObject><iframe src="javascript:alert(1)"></iframe><p onclick="alert(1)">x</p></foreignObject></svg><p>ok</p>`],
		["math xlink", `<math><mtext><a xlink:href="javascript:alert(1)">x</a></mtext></math><p>ok</p>`],
		["iframe srcdoc", `<iframe srcdoc="<script>alert(1)</script>"></iframe><p>ok</p>`],
		["object/embed", `<object data="javascript:alert(1)"></object><embed src="javascript:alert(1)"><p>ok</p>`],
		["style element", `<style>@import url(https://evil.test/x.css); body{display:none}</style><p>ok</p>`],
		["style attribute", `<p style="position:fixed;inset:0;background:url(https://evil.test/beacon)">ok</p>`],
		["base and meta refresh", `<base href="https://evil.test/"><meta http-equiv="refresh" content="0;url=javascript:alert(1)"><p>ok</p>`],
		["form and button", `<form action="https://evil.test"><input name="q"><button formaction="javascript:alert(1)">go</button></form><p>ok</p>`],
		["template", `<template><img src=x onerror=alert(1)></template><p>ok</p>`],
		["link stylesheet", `<link rel="stylesheet" href="https://evil.test/x.css"><p>ok</p>`],
		["id clobbering", `<p id="root" name="api">ok</p>`],
		["data attribute", `<p data-task-ref="seq:1" data-testid="harness-question">ok</p>`],
		["mXSS noscript", `<noscript><p title="</noscript><img src=x onerror=alert(1)>"></noscript><p>ok</p>`],
		["mXSS style in svg", `<svg><style><img src=x onerror=alert(1)></style></svg><p>ok</p>`],
		["comment break-out", `<!--><img src=x onerror=alert(1)>--><p>ok</p>`],
		["CDATA", `<![CDATA[<img src=x onerror=alert(1)>]]><p>ok</p>`],
	];
	for (const [name, html] of vectors) {
		it(`neutralizes: ${name}`, () => {
			const tree = everything(html);
			expect(tree).not.toMatch(/javascript:|onerror|onclick|onload|onmouseover|evil\.test|"style"|"id"|"name"|"src"|"data-/i);
			expect(tree).not.toMatch(/"tag":"(script|style|img|svg|math|iframe|object|embed|base|meta|form|input|button|template|link|noscript)"/);
			expect(kept(html)).toMatch(/<p>ok<\/p>$/);
		});
	}

	it("refuses dangerous link schemes however they are spelled", () => {
		for (const href of [
			"javascript:alert(1)",
			"JaVaScRiPt:alert(1)",
			" javascript:alert(1)",
			"java\tscript:alert(1)",
			"java\nscript:alert(1)",
			"jav&#x61;script:alert(1)",
			"jav&#97;script:alert(1)",
			"&#106;avascript:alert(1)",
			"data:text/html,<script>alert(1)</script>",
			"vbscript:msgbox(1)",
			"file:///etc/passwd",
			"//evil.test/x",
			"/relative",
		]) {
			const tree = kept(`<a href="${href}">x</a>`);
			expect(tree, href).toBe("x");
		}
	});

	it("keeps http, https and mailto links, normalized", () => {
		expect(blockHref("https://example.test/a b")).toBe("https://example.test/a%20b");
		expect(blockHref("mailto:a@b.test")).toBe("mailto:a@b.test");
		expect(blockHref("http://localhost:16037")).toBe("http://localhost:16037/");
	});

	it("shows entity tricks as the literal text they spell, never as markup", () => {
		expect(kept("<p>&lt;script&gt;alert(1)&lt;/script&gt;</p>")).toBe("<p><script>alert(1)</script></p>");
		const block = sanitizeBlock("<p>&lt;img src=x onerror=alert(1)&gt;</p>");
		expect(block.ok && block.nodes[0]).toMatchObject({ kind: "element", tag: "p", children: [{ kind: "text" }] });
	});

	it("smuggles no class past the allowlist", () => {
		expect(blockClassName("fixed inset-0 z-50 card")).toBe("card");
		expect(blockClassName("bg-[url(https://evil.test)] pill")).toBe("pill");
		expect(blockClassName("dev3-ui dev3-block dev3-block-table")).toBeUndefined();
		expect(blockClassName("Card PILL card\u00a0pill")).toBeUndefined();
		expect(blockClassName("card card pill")).toBe("card pill");
		expect(kept(`<div class="fixed inset-0 z-50 bg-overlay">x</div>`)).toBe("<div>x</div>");
		for (const name of BLOCK_CLASSES) expect(name).toMatch(/^[a-z][a-z0-9-]*$/);
	});

	it("unwraps unknown and custom elements, keeping their text", () => {
		expect(kept("<center><font color=red>hi</font></center><my-widget onclick=1>there</my-widget>")).toBe("hithere");
	});
});

describe("sanitizeBlock: refusals", () => {
	it("refuses a source over the size cap before parsing it", () => {
		expect(sanitizeBlock("x".repeat(MAX_BLOCK_SOURCE_CHARS + 1))).toEqual({ ok: false, reason: "too-large" });
	});

	it("refuses too many elements and too deep a nesting", () => {
		expect(sanitizeBlock("<i>x</i>".repeat(2_100))).toEqual({ ok: false, reason: "too-large" });
		expect(sanitizeBlock(`${"<div>".repeat(40)}x${"</div>".repeat(40)}`)).toEqual({ ok: false, reason: "too-large" });
	});

	it("refuses a block left empty by the allowlist", () => {
		expect(sanitizeBlock("<script>alert(1)</script><img src=x>")).toEqual({ ok: false, reason: "empty" });
		expect(sanitizeBlock("   ")).toEqual({ ok: false, reason: "empty" });
	});

	it("keeps a block whose only content is a rule or a bar", () => {
		expect(sanitizeBlock("<progress value=1 max=2></progress>").ok).toBe(true);
	});
});
