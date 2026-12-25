import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { buildKitCss, scopeCss } from "../../../shared/ui-kit/kit-css";

const root = resolve(import.meta.dirname, "../../../..");
const appCss = readFileSync(resolve(root, "src/assets/artifact-template/app.css"), "utf8");
readFileSync(resolve(root, "src/mainview/ui-kit/bridge.css"), "utf8");
readFileSync(resolve(root, "src/mainview/index.css"), "utf8");
buildKitCss(appCss);

describe("scoping the UI kit's CSS (H7)", () => {
	it("prefixes every selector of every form the kit uses, recursing into conditional at-rules", () => {
		const source = `
			/* a comment, with { braces } */
			button, .card > :is(form, .grid) + * { color: red; }
			.check:has(input:checked)::after { content: "a, b { c }"; }
			[data-popover-trigger][aria-expanded="true"] .caret { transform: rotate(180deg); }
			@media (max-width: 560px) { .pill { padding: 2px; } }
			@keyframes spin { from { opacity: 0; } to { opacity: 1; } }
		`;
		expect(scopeCss(source, ".s")).toBe([
			".s button, button.s, .s .card > :is(form, .grid) + *, .card.s > :is(form, .grid) + * { color: red; }",
			'.s .check:has(input:checked)::after, .check:has(input:checked).s::after { content: "a, b { c }"; }',
			'.s [data-popover-trigger][aria-expanded="true"] .caret, [data-popover-trigger][aria-expanded="true"].s .caret { transform: rotate(180deg); }',
			"@media (max-width: 560px) {\n.s .pill, .pill.s { padding: 2px; }\n}",
			"@keyframes spin { from { opacity: 0; } to { opacity: 1; } }",
		].join("\n"));
	});

	it("refuses a region that styles the document instead of a control", () => {
		expect(() => scopeCss(":root { --x: 1; }")).toThrow(/may not style the document/);
		expect(() => scopeCss("html.printing .card { color: red; }")).toThrow(/may not style the document/);
		expect(() => scopeCss(".a, body { color: red; }")).toThrow(/may not style the document/);
		expect(() => scopeCss(".htmlish, .bodyless { color: red; }")).not.toThrow();
	});

	it("scopes rules inside @starting-style and @scope, keeps selector-free at-rules, and refuses any other at-rule", () => {
		expect(scopeCss("@starting-style { button { opacity: 0; } }", ".s")).toBe("@starting-style {\n.s button, button.s { opacity: 0; }\n}");
		expect(scopeCss("@scope (.x) { button { color: red; } }", ".s")).toBe("@scope (.x) {\n.s button, button.s { color: red; }\n}");
		expect(scopeCss("@font-face { font-family: X; }", ".s")).toBe("@font-face { font-family: X; }");
		expect(() => scopeCss("@page { margin: 0; }")).toThrow(/@page is not allowed/);
		expect(() => scopeCss("@document url(x) { button { color: red; } }")).toThrow(/@document is not allowed/);
		expect(() => scopeCss('@import "x.css";')).toThrow(/is not allowed/);
		expect(scopeCss("@layer kit;", ".s")).toBe("@layer kit;");
	});
});

