import { HARNESS_MERMAID_EXAMPLES } from "../../../shared/harness-charts-skill";
import { mermaidConfig } from "../inline-charts/mermaid-config";
import { hostPolicy } from "../inline-charts/mermaid-host";
import { diagramKind, prepareMermaidSource } from "../inline-charts/mermaid-source";
import { cssLoads, sanitizeMermaidSvg, scopeStylesheet } from "../inline-charts/mermaid-svg";
import { readChartPalette } from "../inline-charts/chart-theme";

describe("preparing a ```mermaid fence", () => {
	it("removes init directives, front-matter config and click/link/callback statements, keeping the title", () => {
		const prepared = prepareMermaidSource(
			[
				"---",
				"title: Login",
				"config:",
				"  themeCSS: \"* { background: url(//evil.example) }\"",
				"---",
				"%%{init: {'theme':'forest','fontFamily':'x'}}%%",
				"flowchart LR",
				"  A --> B",
				'  click A "https://evil.example" "tip"',
				"  click B callback",
			].join("\n"),
		);
		expect(prepared.source).toBe("---\ntitle: Login\n---\n\nflowchart LR\n  A --> B");
		expect(prepared.kind).toBe("flowchart");
		expect(prepared.removed).toBe(5);
	});

	it("removes a class diagram's link and callback lines but keeps a node that is merely named link", () => {
		const prepared = prepareMermaidSource('classDiagram\n  class link\n  link Shape "https://evil.example"\n  callback Shape "fn"');
		expect(prepared.source).toBe("classDiagram\n  class link");
		expect(prepared.removed).toBe(2);
	});

	it("names the diagram from its first keyword, dropping -v2/-beta", () => {
		expect(diagramKind("%% note\n\nstateDiagram-v2\n  [*] --> A")).toBe("stateDiagram");
		expect(diagramKind("radar-beta\n  axis a")).toBe("radar");
		expect(diagramKind("sequenceDiagram\n  A->>B: hi")).toBe("sequenceDiagram");
		expect(diagramKind("<img src=x>")).toBeNull();
	});

	it.each(HARNESS_MERMAID_EXAMPLES.map((example) => [example.title, example.source]))("the skill's %s example passes untouched", (_title, source) => {
		const prepared = prepareMermaidSource(source);
		expect(prepared.removed).toBe(0);
		expect(prepared.source).toBe(source.trim());
		expect(prepared.kind).not.toBeNull();
	});
});

describe("the diagram host", () => {
	it("lets nothing load: no network of any kind, scripts only with the nonce", () => {
		const policy = hostPolicy("abc");
		expect(policy).toContain("default-src 'none'");
		expect(policy).toContain("script-src 'nonce-abc'");
		expect(policy).toContain("connect-src 'none'");
		expect(policy).toContain("img-src data:");
		expect(policy).not.toMatch(/https?:|\*/);
	});

	it("configures Mermaid strict, without its error drawing, themed from dev3's palette", () => {
		const config = mermaidConfig(readChartPalette(), "Inter", 760);
		expect(config).toMatchObject({ securityLevel: "strict", suppressErrorRendering: true, theme: "base", startOnLoad: false });
		const vars = config.themeVariables as Record<string, unknown>;
		expect(vars.primaryTextColor).toBe("rgb(215, 212, 206)");
		expect(vars.darkMode).toBe(true);
		expect(vars.pie1).toBe("rgb(139, 184, 250)");
		expect((config.gantt as Record<string, unknown>).useWidth).toBe(760);
		expect(vars.cScale0).not.toBe("rgb(139, 184, 250)");
		expect((mermaidConfig(readChartPalette(), "Inter", 760, "radar").themeVariables as Record<string, unknown>).cScale0).toBe("rgb(139, 184, 250)");
	});
});

describe("Mermaid's SVG, before it reaches the app's document", () => {
	const root = "dm1z";
	const svg = (inner: string, style = "") =>
		// <style> and <script> go last: happy-dom's parser drops everything after them inside an <svg> (browsers do not).
		`<svg id="${root}" xmlns="http://www.w3.org/2000/svg" viewBox="0 0 200 100" style="max-width: 200px">${inner}<style>${style}</style></svg>`;

	it("keeps one gantt date where d3 ticked the same day twice", () => {
		const tick = (label: string) => `<g class="tick"><line></line><text>${label}</text></g>`;
		const safe = sanitizeMermaidSvg(svg(`<g class="grid">${["Dec 14", "Dec 14", "Dec 15", "Dec 15", "Dec 16"].map(tick).join("")}</g>`), root);
		expect(Array.from(safe!.svg.querySelectorAll(".tick text")).map((text) => text.textContent)).toEqual(["Dec 14", "Dec 15", "Dec 16"]);
		expect(safe!.svg.querySelectorAll(".tick line")).toHaveLength(5);
	});

	it("drops what loads, runs or navigates, and keeps shapes, text and fragment references", () => {
		const safe = sanitizeMermaidSvg(
			svg(
				`<image href="https://evil.example/i.png"></image><rect onclick="alert(1)" fill="url(#grad)" width="10" height="10"></rect>` +
					`<a href="https://evil.example"><text class="label">go</text></a><use href="https://evil.example/s.svg#x"></use><use href="#marker"></use>` +
					`<foreignObject><div><img src="https://evil.example/p.png"><span style="background:url(//evil.example)">hi</span></div></foreignObject>` +
					`<animate attributeName="href" to="javascript:alert(1)"></animate><script>alert(1)</script>`,
			),
			root,
		);
		expect(safe).not.toBeNull();
		const out = safe!.svg.outerHTML;
		expect(out).not.toMatch(/script|evil\.example|onclick|<image|<img|<a |<animate|javascript:/);
		expect(out).toContain('fill="url(#grad)"');
		expect(out).toContain('href="#marker"');
		expect(safe!.svg.querySelector("text.label")?.textContent).toBe("go");
		expect(safe!.svg.querySelector("text.label")?.parentElement?.localName).toBe("g");
		expect(safe!.svg.querySelector("foreignObject span")?.textContent).toBe("hi");
		expect(safe!.svg.querySelector("foreignObject span")?.hasAttribute("style")).toBe(false);
	});

	it("sizes the drawing from its viewBox and drops Mermaid's inline max-width", () => {
		const safe = sanitizeMermaidSvg(svg("<rect></rect>"), root)!;
		expect([safe.width, safe.height]).toEqual([200, 100]);
		expect(safe.svg.getAttribute("width")).toBe("200");
		expect(safe.svg.hasAttribute("style")).toBe(false);
		expect(safe.svg.getAttribute("role")).toBe("img");
		expect(sanitizeMermaidSvg("<div>no svg</div>", root)).toBeNull();
	});

	it("knows CSS that fetches from CSS that only points inside the drawing", () => {
		expect(cssLoads("fill: url(#arrow)")).toBe(false);
		expect(cssLoads("background: url( 'https://x' )")).toBe(true);
		expect(cssLoads("background: \\75 rl(//x)")).toBe(true);
		expect(cssLoads("@import 'x.css'")).toBe(true);
		expect(cssLoads("background: image-set('a.png' 1x)")).toBe(true);
	});

	it.runIf(typeof CSSStyleSheet !== "undefined" && "replaceSync" in CSSStyleSheet.prototype)("keeps only stylesheet rules scoped to this drawing", () => {
		const css = scopeStylesheet(`#dm1z .node rect { fill: red; } body { display: none; } #dm1z .x { background: url(//evil.example); } @keyframes spin { to { opacity: 0 } }`, root);
		expect(css).toContain("#dm1z .node rect");
		expect(css).not.toMatch(/body|evil|keyframes/);
	});
});
