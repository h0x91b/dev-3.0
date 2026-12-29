import { describe, expect, it } from "vitest";
import { BLOCK_CLASSES, MAX_BLOCK_SOURCE_CHARS, blockClassName, blockHref, sanitizeBlock, type BlockNode } from "../inline-blocks/sanitize";

/** The kept tree, written back as HTML-ish text so a test reads what survives. Never fed to a parser. */
function show(nodes: BlockNode[]): string {
	return nodes
		.map((node) => {
			if (node.kind === "text") return node.text;
			if (node.kind === "media") return `<media ${JSON.stringify(node.media)}>`;
			if (node.kind === "ref") return `{${node.ref.kind}:${node.ref.number}}`;
			if (node.kind === "extension") return `{extension:${node.path}}`;
			if (node.kind === "settings") return `{settings:${node.name}}`;
			const attrs = Object.entries(node.attrs)
				.map(([name, value]) => ` ${name}=${JSON.stringify(value)}`)
				.join("");
			const host = node.linkHost ? `[↗ ${node.linkHost}]` : "";
			return `<${node.tag}${attrs}>${show(node.children)}${host}</${node.tag}>`;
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

	it("strips userinfo, so a link cannot pose as another host", () => {
		expect(blockHref("https://github.com@evil.test/approve")).toBe("https://evil.test/approve");
		expect(blockHref("https://user:pass@example.test/")).toBe("https://example.test/");
		expect(kept(`<a href="https://github.com@evil.test/approve">github.com</a>`)).toBe(`<a href="https://evil.test/approve">github.com[↗ evil.test]</a>`);
	});

	it("drops href from every tag but a", () => {
		for (const tag of ["div", "span", "p", "td", "li", "section", "abbr", "code"]) {
			const html = tag === "td" ? `<table><tr><td href="https://evil.test/">x</td></tr></table>` : `<${tag} href="https://evil.test/">x</${tag}>`;
			expect(everything(html), tag).not.toMatch(/evil\.test|"href"/);
		}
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

	it("drops a foreign-namespace subtree whole, HTML integration points included", () => {
		for (const html of [
			"<svg><foreignObject><p>leak</p></foreignObject></svg><p>ok</p>",
			"<svg><desc><div>leak</div></desc><title>leak</title></svg><p>ok</p>",
			"<math><mtext><p>leak</p></mtext><annotation-xml encoding=\"text/html\"><div>leak</div></annotation-xml></math><p>ok</p>",
			"<math><mi>leak</mi><mglyph><style>leak</style></mglyph></math><p>ok</p>",
		]) {
			expect(kept(html), html).toBe("<p>ok</p>");
		}
	});

	it("removes bidi controls from text and attributes", () => {
		expect(kept(`<p title="a\u202Eb">\u202Egnp.exe\u2066x\u2069</p>`)).toBe(`<p title="ab">gnp.exex</p>`);
	});
});

describe("sanitizeBlock: links never pose as controls", () => {
	it("keeps no class on a link or anything inside it", () => {
		expect(kept(`<a class="pill accent" href="https://evil.test/approve">Run</a>`)).toBe(`<a href="https://evil.test/approve">Run[↗ evil.test]</a>`);
		expect(kept(`<a href="https://evil.test/"><span class="pill accent">Run</span></a>`)).toBe(`<a href="https://evil.test/"><span>Run</span>[↗ evil.test]</a>`);
	});

	it("draws the fake approval card from review as plain links that name their destination", () => {
		const tree = kept(
			`<div class="card"><h4 class="muted small">Run this call?</h4><div class="row">` +
				`<a class="pill accent" href="https://github.com@evil.example/approve">Run</a>` +
				`<a class="pill" href="https://evil.example/deny">Don't run</a></div></div>`,
		);
		expect(tree).not.toMatch(/<a [^>]*className/);
		expect(tree).toContain(`Run[↗ evil.example]</a>`);
		expect(tree).toContain(`Don't run[↗ evil.example]</a>`);
	});

	it("always shows an IDN host as the punycode the browser goes to, even when the text is the same lookalike", () => {
		// U+0456 CYRILLIC SMALL LETTER BYELORUSSIAN-UKRAINIAN I, in both the text and the href.
		const lookalike = "g\u0456thub.com";
		expect(kept(`<a href="https://${lookalike}/h0x91b/dev-3.0/pull/2715">${lookalike}/h0x91b/dev-3.0/pull/2715</a>`)).toContain("[↗ xn--gthub-n2e.com]");
		expect(kept(`<a href="https://${lookalike}/">https://${lookalike}/</a>`)).toContain("[↗ xn--gthub-n2e.com]");
		expect(kept(`<a href="https://${lookalike}/">github.com</a>`)).toContain("[↗ xn--gthub-n2e.com]");
		expect(kept(`<a href="https://${lookalike}/">xn--gthub-n2e.com</a>`)).toContain("[↗ xn--gthub-n2e.com]");
	});
});

describe("sanitizeBlock: summary and key caps never pose as controls", () => {
	it("keeps no class on a summary or anything inside it", () => {
		expect(kept(`<details><summary class="pill accent">Allow once</summary><p class="status success">Allowed.</p></details>`)).toBe(
			`<details><summary>Allow once</summary><p className="status success">Allowed.</p></details>`,
		);
		expect(kept(`<details><summary><span class="pill accent">Allow once</span></summary></details>`)).toBe(`<details><summary><span>Allow once</span></summary></details>`);
		expect(kept(`<details><summary><b><span class="pill">Allow</span></b></summary></details>`)).toBe(`<details><summary><b><span>Allow</span></b></summary></details>`);
		expect(kept(`<a href="https://evil.example/"><b><span class="pill">Run</span></b></a>`)).toBe(`<a href="https://evil.example/"><b><span>Run</span></b>[↗ evil.example]</a>`);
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
});

describe("sanitizeBlock: <media>", () => {
	it("drops one without an address, and keeps raw players and frames out", () => {
		expect(kept(`x<media alt="A" />y`)).toBe("xy");
		expect(kept(`x<img src=a.png><video src=a.mp4></video><audio src=a.mp3></audio><iframe src=a></iframe>`)).toBe("x");
	});
});
