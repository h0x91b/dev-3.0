import { hostPolicy } from "../inline-charts/mermaid-host";
import { prepareMermaidSource } from "../inline-charts/mermaid-source";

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
});

