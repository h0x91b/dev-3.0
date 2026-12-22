import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { compositeOver, parseRgbTriple, wcagRatio, type RGB } from "../contrast-check";

const read = (path: string) => readFileSync(resolve(import.meta.dirname, "..", path), "utf8");
const css = read("index.css").replace(/\/\*[\s\S]*?\*\//g, "");
const lightAt = css.indexOf('[data-theme="light"] {');
const themes = { dark: css.slice(0, lightAt), light: css.slice(lightAt) };

const token = (block: string, name: string) => new RegExp(`--${name}:\\s*([^;]+);`).exec(block)?.[1].trim();
const rgb = (block: string, name: string) => parseRgbTriple(token(block, name) ?? "");
const alpha = (theme: keyof typeof themes, name: string) => Number(token(themes[theme], name) ?? token(themes.dark, name));
const stop = (block: string, name: string) => {
	const hex = token(block, `bg-grad-${name}`) ?? "";
	return [1, 3, 5].map((i) => Number.parseInt(hex.slice(i, i + 2), 16)) as RGB;
};
const block = (from: string) => {
	const start = css.indexOf(from);
	expect(start).toBeGreaterThan(-1);
	return css.slice(start, css.indexOf("\n}\n", start));
};

describe("glass surfaces", () => {
	it("lists -webkit-backdrop-filter first everywhere, or the minifier drops the one Chromium needs", () => {
		for (const path of ["index.css", "harness/conversation.css", "ui-kit/bridge.css"]) {
			const source = read(path).replace(/\/\*[\s\S]*?\*\//g, "");
			for (const [, body] of source.matchAll(/\{([^{}]*backdrop-filter[^{}]*)\}/g)) {
				expect(body, path).toMatch(/-webkit-backdrop-filter:[^;]+;\s*backdrop-filter:/);
			}
		}
	});

	it("keeps fills over content dense enough to read where the blur is not painted", () => {
		for (const theme of ["dark", "light"] as const) {
			for (const name of ["glass-bar-alpha", "glass-float-alpha", "glass-dialog-alpha"]) {
				expect(alpha(theme, name), `${theme} ${name}`).toBeGreaterThanOrEqual(0.94);
			}
		}
	});

	it("adds no backdrop filter to surfaces that only have the gradient behind them", () => {
		for (const selector of [".glass-column {", ".glass-card {", ".glass-header {"]) {
			const start = css.indexOf(`\n${selector}`);
			expect(css.slice(start, css.indexOf("}", start))).not.toContain("backdrop-filter");
		}
	});

	it("carries bar and menu-host glass on a pseudo-element, so fixed menus inside keep the viewport", () => {
		expect(block(".glass-bar,\n.glass-float.glass-host {")).toMatch(/background-color: transparent;\s*-webkit-backdrop-filter: none;\s*backdrop-filter: none;/);
		expect(css).toMatch(/\.glass-bar::before \{[^}]*backdrop-filter: var\(--glass-blur-bar\)/);
		expect(css).toMatch(/\.glass-float\.glass-host::before \{[^}]*backdrop-filter: var\(--glass-blur-float\)/);
		expect(read("components/TaskContextMenu.tsx")).toContain("glass-float glass-host");
	});

	it("goes solid for reduced transparency and without backdrop-filter", () => {
		const reduce = block("@media (prefers-reduced-transparency: reduce)");
		for (const name of ["column", "card", "card-hover", "page-card", "page-card-hover", "header", "panel", "bar", "float", "dialog"]) {
			expect(reduce, name).toMatch(new RegExp(`--glass-${name}: rgb\\(var\\(--surface-[a-z-]+\\)\\);`));
		}
		for (const name of ["bar", "float", "scrim"]) expect(reduce).toContain(`--glass-blur-${name}: none;`);
		const unsupported = block("@supports not ((backdrop-filter: blur(1px))");
		for (const name of ["bar", "float", "dialog"]) expect(unsupported).toMatch(new RegExp(`--glass-${name}: rgb\\(var\\(--surface-`));
	});

	it.each(["dark", "light"] as const)("keeps %s quiet text legible on panels and page cards at every gradient stop", (theme) => {
		const source = themes[theme];
		const ink = rgb(source, "text-tertiary");
		for (const [fill, opacity] of [["glass-header-rgb", "glass-panel-alpha"], ["glass-card-rgb", "glass-page-card-alpha"]]) {
			for (const name of ["from", "mid", "to"]) {
				const surface = compositeOver(rgb(source, fill), alpha(theme, opacity), stop(source, name));
				expect(wcagRatio(ink, surface), `${opacity} at ${name}`).toBeGreaterThanOrEqual(4.45);
			}
		}
	});
});
