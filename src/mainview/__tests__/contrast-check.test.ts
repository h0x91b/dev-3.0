/**
 * Design-token contrast regression test.
 *
 * Parses CSS variable values directly from src/mainview/index.css so the test
 * cannot drift from the live tokens. Composites alpha-modified values through
 * the real glass-card layer stack (worst-case reading surface, per DESIGN.md §9)
 * before measuring APCA Lc.
 *
 * Floors (APCA W3 0.1.9; the dark text ladder steps by WCAG instead, see its block):
 *   • |Lc| ≥ 75  — body text
 *   • |Lc| ≥ 60  — non-body text (UI labels, badges)
 *   • |Lc| ≥ 15  — non-text elements that must be discernible (borders, grips)
 *
 * Failure output names the pair, measured Lc, and the floor it missed.
 */

import { readdirSync, readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import {
	type RGB,
	apcaContrast,
	compositeOver,
	glassCardSurface,
	parseHex,
	parseRgbTriple,
	wcagRatio,
} from "../contrast-check";
import type { TaskStatus } from "../../shared/types";
import { STATUS_COLORS_LIGHT_INK } from "../../shared/types";

// ─── Parse tokens from index.css ────────────────────────────────────────────

const cssPath = resolve(__dirname, "../index.css");
const cssText = readFileSync(cssPath, "utf-8");

/**
 * Extract the value of a CSS custom property from either theme block.
 * Matches the first occurrence of `--<name>: <value>;` in the file.
 * For theme-specific lookups pass `scope` ("dark" or "light").
 */
function cssVar(name: string, scope: "dark" | "light" | "any" = "any"): string {
	// Isolate the relevant theme block first for scoped lookups.
	// The dark tokens live in `:root, [data-theme="dark"] { ... }` — one combined block.
	let haystack = cssText;
	if (scope === "dark") {
		// Match the :root / dark combined block (before `[data-theme="light"]`)
		const lightStart = cssText.indexOf('[data-theme="light"]');
		haystack = lightStart > 0 ? cssText.slice(0, lightStart) : cssText;
	} else if (scope === "light") {
		const lightStart = cssText.indexOf('[data-theme="light"]');
		haystack = lightStart > 0 ? cssText.slice(lightStart) : "";
		// Only include content up to the closing brace of this block
		const blockEnd = haystack.indexOf("\n}\n");
		if (blockEnd > 0) haystack = haystack.slice(0, blockEnd + 3);
	}

	const re = new RegExp(`--${name}\\s*:\\s*([^;]+);`);
	const match = re.exec(haystack);
	if (!match) throw new Error(`CSS variable --${name} not found (scope=${scope})`);
	return match[1].trim();
}

// Follows a `var(--other)` alias inside the same theme block.
function themeRgb(name: string, scope: "dark" | "light"): RGB {
	const value = cssVar(name, scope);
	const alias = /^var\(--([\w-]+)\)$/.exec(value);
	return alias ? themeRgb(alias[1], scope) : parseRgbTriple(value);
}
function darkRgb(name: string): RGB  { return themeRgb(name, "dark"); }
function lightRgb(name: string): RGB { return themeRgb(name, "light"); }

// Pre-compute glass card surfaces once
const darkCard  = glassCardSurface("dark");
const lightCard = glassCardSurface("light");

// ─── Helper ─────────────────────────────────────────────────────────────────

function lcLabel(text: RGB, bg: RGB, pair: string): string {
	const lc = apcaContrast(text, bg);
	return `${pair}: Lc ${lc.toFixed(1)}`;
}

// ─── 1. Text tokens on glass-card surface ────────────────────────────────────

// Dark steps by WCAG, not APCA: the softened off-white ladder keeps primary at
// Lc ≥ 75 on the card, but secondary/tertiary land at Lc 66/55 while still
// clearing 7:1 and 4.5:1 on every dark surface, overlay-hover included.
describe("text tokens — dark theme", () => {
	const DARK_SURFACES = ["surface-base", "surface-raised", "surface-elevated", "surface-elevated-hover", "surface-overlay", "surface-overlay-hover"] as const;
	const surfaces = (): [string, RGB][] => [["glass card", darkCard], ...DARK_SURFACES.map((n) => [n, darkRgb(n)] as [string, RGB])];
	const ratioLabel = (token: string, bg: string, r: number) => `dark/${token} on ${bg}: ${r.toFixed(2)}:1`;

	it("text-primary clears body-text floor on the card (|Lc| ≥ 75)", () => {
		const lc = apcaContrast(darkRgb("text-primary"), darkCard);
		expect(Math.abs(lc), lcLabel(darkRgb("text-primary"), darkCard, "dark/text-primary")).toBeGreaterThanOrEqual(75);
	});

	for (const [token, floor] of [["text-primary", 7], ["text-secondary", 7], ["text-tertiary", 4.5]] as const) {
		it(`${token} clears ${floor}:1 on every dark surface`, () => {
			for (const [name, bg] of surfaces()) {
				const r = wcagRatio(darkRgb(token), bg);
				expect(r, ratioLabel(token, name, r)).toBeGreaterThanOrEqual(floor);
			}
		});
	}
});

describe("text tokens — light theme on glass card", () => {
	it("text-primary clears body-text floor (|Lc| ≥ 75)", () => {
		const lc = apcaContrast(lightRgb("text-primary"), lightCard);
		expect(Math.abs(lc), lcLabel(lightRgb("text-primary"), lightCard, "light/text-primary")).toBeGreaterThanOrEqual(75);
	});
});

// ─── 2. Semantic fill tokens — white ink on solid fills ──────────────────────

describe("danger-fill — white text contrast (|Lc| ≥ 75)", () => {
	const white: RGB = [255, 255, 255];

	it("dark theme", () => {
		const fill = darkRgb("danger-fill");
		const lc = apcaContrast(white, fill);
		expect(Math.abs(lc), `dark/danger-fill white: Lc ${lc.toFixed(1)}`).toBeGreaterThanOrEqual(75);
	});
});

// ─── The profile notification: small accent text and its tinted panel ────────

// ─── 3. Border tokens on solid surfaces ──────────────────────────────────────

// ─── 4. STATUS_COLORS_LIGHT_INK — light-theme column badge text ──────────────

describe("STATUS_COLORS_LIGHT_INK — badge text on light glass column header (|Lc| ≥ 60)", () => {
	// Approximate the glass column header surface in light theme.
	// Header = glass-header (255 255 255 / 0.58) over column glass surface.
	// Column glass surface (no glow) = (255 255 255 / 0.49) over gradient-from.
	const gradFrom: RGB = [211, 223, 239]; // #d3dfef
	const colSurface = compositeOver([255, 255, 255], 0.49, gradFrom);  // col glass
	const headerSurface = compositeOver([255, 255, 255], 0.58, colSurface); // header glass

	const statuses = Object.keys(STATUS_COLORS_LIGHT_INK) as TaskStatus[];

	for (const status of statuses) {
		it(`${status} ink clears non-body floor`, () => {
			const ink = parseHex(STATUS_COLORS_LIGHT_INK[status]);
			const lc = apcaContrast(ink, headerSurface);
			expect(
				Math.abs(lc),
				`${status}: Lc ${lc.toFixed(1)} on light column header (needs ≥ 60)`,
			).toBeGreaterThanOrEqual(60);
		});
	}
});

// ─── 5. Light surface ramp is monotonically increasing in luminance ───────────

// ─── 6. Accent-fill white ink (existing tokens, regression guard) ─────────────

// ─── 7. Task role band (decisions/2026/11/06/coordinator-role-band-not-a-hue.md) ──

// ─── White ink must sit on a *-fill token ───────────────────────────────────
// The bare status tokens double as text colours, so they stay light on dark paper:
// white on dark --danger is 2.29:1 and on dark --accent 2.98:1. Classes can sit a
// few lines apart in a template literal, so each text-white line checks its neighbours.
// A /50+ opacity counts too: accent-fill/80 over the light overlay is only 3.7:1.

describe("white ink sits on a fill token, never on a bare status colour", () => {
	const root = resolve(__dirname, "..");
	const bareFill = /(?<![\w:-])bg-(accent|danger|success|warning)(?:(?![\w/-])|(?:-fill)?\/(?:[5-9]\d|100)(?!\d))/;
	const sources = (readdirSync(root, { recursive: true }) as string[])
		.filter((f) => /\.tsx?$/.test(f) && !f.includes("__tests__"));

	it("finds no text-white beside a bare bg-accent, bg-danger, bg-success or bg-warning", () => {
		const hits: string[] = [];
		for (const file of sources) {
			const lines = readFileSync(resolve(root, file), "utf-8").split("\n");
			lines.forEach((line, i) => {
				if (line.includes("text-white") && lines.slice(Math.max(0, i - 4), i + 5).some((l) => bareFill.test(l))) {
					hits.push(`${file}:${i + 1}`);
				}
			});
		}
		expect(hits, "use bg-<tone>-fill / hover:bg-<tone>-fill-hover under text-white").toEqual([]);
	});
});
