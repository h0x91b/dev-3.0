import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { KIT_SCOPE, buildKitCss, extractKitRegions, readKitTokens, scopeCss } from "../../../shared/ui-kit/kit-css";
import { KIT_CSS_ID, STARTER_APP_CSS, dev3UiKitCss } from "../../../shared/ui-kit/vite-plugin";

const root = resolve(import.meta.dirname, "../../../..");
const appCss = readFileSync(resolve(root, "src/assets/artifact-template/app.css"), "utf8");
const bridgeCss = readFileSync(resolve(root, "src/mainview/ui-kit/bridge.css"), "utf8");
const appTokensCss = readFileSync(resolve(root, "src/mainview/index.css"), "utf8");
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

	it("scopes rules inside @starting-style and @scope, keeps selector-free at-rules, and refuses any other at-rule", () => {
		expect(scopeCss("@starting-style { button { opacity: 0; } }", ".s")).toBe("@starting-style {\n.s button, button.s { opacity: 0; }\n}");
		expect(scopeCss("@scope (.x) { button { color: red; } }", ".s")).toBe("@scope (.x) {\n.s button, button.s { color: red; }\n}");
		expect(scopeCss("@font-face { font-family: X; }", ".s")).toBe("@font-face { font-family: X; }");
		expect(() => scopeCss("@page { margin: 0; }")).toThrow(/@page is not allowed/);
		expect(() => scopeCss("@document url(x) { button { color: red; } }")).toThrow(/@document is not allowed/);
		expect(() => scopeCss('@import "x.css";')).toThrow(/is not allowed/);
		expect(scopeCss("@layer kit;", ".s")).toBe("@layer kit;");
	});

	it("joins the scope before a legacy single-colon pseudo-element", () => {
		expect(scopeCss(".a:before { content: ''; }", ".s")).toBe(".s .a:before, .a.s:before { content: ''; }");
		expect(scopeCss(".a:first-letter { color: red; }", ".s")).toBe(".s .a:first-letter, .a.s:first-letter { color: red; }");
	});

	it("refuses a rule keyed on the app theme, which could never match under the scope", () => {
		expect(() => scopeCss('[data-theme="light"] .switch { color: red; }')).toThrow(/through tokens/);
		expect(() => scopeCss('.a, [data-palette="beige"] .b { color: red; }')).toThrow(/through tokens/);
	});

	it("keeps comment markers inside strings", () => {
		expect(scopeCss('.a::after { content: "/*"; } .b { color: red; } /* x */', ".s")).toBe(
			'.s .a::after, .a.s::after { content: "/*"; }\n.s .b, .b.s { color: red; }',
		);
	});

	it("refuses unbalanced region markers", () => {
		expect(() => extractKitRegions(".a {}")).toThrow(/no @dev3-ui-kit region/);
		expect(() => extractKitRegions("/* @dev3-ui-kit:start */ .a {}")).toThrow(/without an end/);
		expect(() => extractKitRegions(".a {} /* @dev3-ui-kit:end */")).toThrow(/without a start/);
	});
});

describe("wiring the kit into the app build (review 2654 S4)", () => {
	type Hook = (this: { addWatchFile: (file: string) => void }, id: string) => string | null;
	const plugin = dev3UiKitCss();
	const watched: string[] = [];
	const context = { addWatchFile: (file: string) => watched.push(file) };

	it("imports the kit by a virtual id that only the plugin resolves, so a missing plugin fails the build", () => {
		const styles = readFileSync(resolve(root, "src/mainview/ui-kit/styles.ts"), "utf8");
		expect(styles).toContain(`import "${KIT_CSS_ID}";`);
		expect(styles).not.toMatch(/app\.css/);
		expect(readFileSync(resolve(root, "vite.config.ts"), "utf8")).toMatch(/plugins: \[[^\]]*dev3UiKitCss\(\)/);
	});

	it("serves the scoped kit for that id and nothing else", () => {
		const resolveId = plugin.resolveId as unknown as Hook;
		const load = plugin.load as unknown as Hook;
		const id = resolveId.call(context, KIT_CSS_ID);
		expect(id).toBeTruthy();
		expect(resolveId.call(context, STARTER_APP_CSS)).toBeNull();
		expect(load.call(context, STARTER_APP_CSS)).toBeNull();
		expect(load.call(context, id as string)).toBe(kitCss);
		expect(watched).toEqual([STARTER_APP_CSS]);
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
			".pill", ".pill.success", ".pill.warning", ".pill.accent", ".pill.danger", ".popover", ".popover button", "a.button", "a.button.primary",
		]) {
			expect(kitCss, selector).toMatch(new RegExp(`${KIT_SCOPE.replace(/[().]/g, "\\$&")} ${selector.replace(/\./g, "\\.")}[ ,:{]`));
		}
	});

	it("gives a link the whole button skin, not only its primary colours", () => {
		const scoped = (selector: string) => `${KIT_SCOPE} ${selector}, ${selector}${KIT_SCOPE}`;
		expect(kitCss).toContain(`${scoped("button")}, ${scoped("a.button")} { padding: 8px 12px; border: 1px solid`);
		expect(kitCss).toContain(`${scoped("button.primary")}, ${scoped("a.button.primary")} {`);
	});

	it("keeps report-only styling out of the app", () => {
		expect(kitCss).not.toMatch(/\.evidence-|\.kpi|\.chart-host|\.toast|\.section-nav/);
	});

	describe("text the kit writes in a status token stays readable in every app theme", () => {
		type Rgb = [number, number, number];
		const block = (css: string, selector: string) => {
			const start = css.indexOf(`${selector} {`);
			if (start === -1) throw new Error(`no ${selector} block`);
			return css.slice(start, css.indexOf("\n}", start));
		};
		const triplets = (body: string) => Object.fromEntries(
			[...body.matchAll(/(--[\w-]+):\s*(\d+) (\d+) (\d+);/g)].map((m) => [m[1], [Number(m[2]), Number(m[3]), Number(m[4])] as Rgb]),
		);
		const light = triplets(block(appTokensCss, '[data-theme="light"]'));
		const themes: Record<string, Record<string, Rgb>> = {
			dark: triplets(block(appTokensCss, '[data-theme="dark"]')),
			light,
			beige: { ...light, ...triplets(block(appTokensCss, '[data-theme="light"][data-palette="beige"]')) },
		};
		const bridge = Object.fromEntries([...block(bridgeCss, ".dev3-ui").matchAll(/(--dev3-[\w-]+):\s*var\((--[\w-]+)\)/g)].map((m) => [m[1], m[2]]));
		const luminance = (rgb: Rgb) => {
			const [r, g, b] = rgb.map((v) => (v / 255 <= 0.03928 ? v / 255 / 12.92 : ((v / 255 + 0.055) / 1.055) ** 2.4));
			return 0.2126 * r + 0.7152 * g + 0.0722 * b;
		};
		const contrast = (a: Rgb, b: Rgb) => {
			const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
			return (hi + 0.05) / (lo + 0.05);
		};
		const over = (base: Rgb, tint: Rgb, alpha: number): Rgb => base.map((v, i) => v * (1 - alpha) + tint[i] * alpha) as Rgb;
		const STATUS = /^--dev3-(accent|accent-ink|success|warning|danger)$/;
		const inkRules = kitCss.split("\n").flatMap((rule) => {
			const ink = /[{;] color: rgb\(var\((--dev3-[\w-]+)(?:, var\((--dev3-[\w-]+)\))?\)\)/.exec(rule);
			if (!ink || !STATUS.test(ink[1])) return [];
			const tint = /background: rgb\(var\((--dev3-[\w-]+)\) \/ ([.\d]+)\)/.exec(rule);
			return [{ rule: rule.slice(0, 60), ink: bridge[ink[1]] ? ink[1] : ink[2], tint: tint?.[1], alpha: Number(tint?.[2] ?? 0) }];
		});

		it("finds the kit's status-coloured text", () => {
			expect(inkRules.map((r) => r.rule).join("\n")).toMatch(/\.pill\.warning/);
			expect(inkRules.length).toBeGreaterThanOrEqual(6);
		});

		for (const [theme, tokens] of Object.entries(themes)) {
			it(`reaches 4.5:1 in ${theme}`, () => {
				const failures = inkRules.flatMap(({ rule, ink, tint, alpha }) => {
					const text = tokens[bridge[ink]];
					return ["--surface-raised", "--surface-elevated"].flatMap((surface) => {
						const paper = tint ? over(tokens[surface], tokens[bridge[tint]], alpha) : tokens[surface];
						const ratio = contrast(text, paper);
						return ratio < 4.5 ? [`${rule} on ${surface}: ${ratio.toFixed(2)}:1`] : [];
					});
				});
				expect(failures).toEqual([]);
			});
		}
	});
});
