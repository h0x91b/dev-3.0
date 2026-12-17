import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { KIT_SCOPE, buildKitCss, extractKitRegions, readKitTokens, scopeCss } from "../../../shared/ui-kit/kit-css";

const root = resolve(import.meta.dirname, "../../../..");
const appCss = readFileSync(resolve(root, "src/assets/artifact-template/app.css"), "utf8");
const bridgeCss = readFileSync(resolve(root, "src/mainview/ui-kit/bridge.css"), "utf8");
const kitCss = buildKitCss(appCss);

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

	it("refuses unbalanced region markers", () => {
		expect(() => extractKitRegions(".a {}")).toThrow(/no @dev3-ui-kit region/);
		expect(() => extractKitRegions("/* @dev3-ui-kit:start */ .a {}")).toThrow(/without an end/);
		expect(() => extractKitRegions(".a {} /* @dev3-ui-kit:end */")).toThrow(/without a start/);
	});
});

describe("the UI kit built from the artifact starter's app.css", () => {
	const rules = kitCss.split("\n").filter((line) => line.includes("{") && !line.startsWith("@") && !line.startsWith("}"));

	it("scopes every rule to .dev3-ui, which may also be the control itself", () => {
		expect(rules.length).toBeGreaterThan(50);
		for (const rule of rules) expect(rule.startsWith(`${KIT_SCOPE} `), rule).toBe(true);
		expect(kitCss).toContain(`${KIT_SCOPE} .card, .card${KIT_SCOPE} {`);
		expect(kitCss).toContain(`${KIT_SCOPE} ::placeholder, ${KIT_SCOPE}::placeholder {`);
	});

	it("reads only tokens the app's bridge maps", () => {
		const bridged = new Set([...bridgeCss.matchAll(/(--dev3-[\w-]+)\s*:/g)].map((m) => m[1]));
		// `--dev3-tone` is set per element by an author and always read with a fallback.
		const unbridged = readKitTokens(kitCss).filter((token) => !bridged.has(token) && token !== "--dev3-tone");
		expect(unbridged).toEqual([]);
	});

	it("carries every control the harness renders with kit classes", () => {
		for (const selector of [
			"button", "button.primary", "button.ghost", "button:focus-visible", "textarea", ".card", ".status", ".dot",
			".pill", ".pill.success", ".pill.warning", ".pill.accent", ".pill.danger", ".popover", ".popover button",
		]) {
			expect(kitCss, selector).toMatch(new RegExp(`${KIT_SCOPE.replace(/[().]/g, "\\$&")} ${selector.replace(/\./g, "\\.")}[ ,:{]`));
		}
	});

	it("keeps report-only styling out of the app", () => {
		expect(kitCss).not.toMatch(/\.evidence-|\.kpi|\.chart-host|\.toast|\.section-nav/);
	});
});
