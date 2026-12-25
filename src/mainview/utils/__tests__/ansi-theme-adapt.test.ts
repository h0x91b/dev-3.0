import { describe, expect, it } from "vitest";
import { createAnsiThemeFilter, type ThemeMode } from "../ansi-theme-adapt";

const ESC = "\x1b";

function filterAll(chunks: string[], mode: ThemeMode = "light"): string {
	const filter = createAnsiThemeFilter();
	return chunks.map((c) => filter(c, mode)).join("");
}

const LIGHT_DIM = "38;2;130;130;130";

describe("createAnsiThemeFilter — dim handling (both themes)", () => {
	it("drops dim when an explicit color overrides it (color wins)", () => {
		// `1;2;31` = bold + dim + red → the red takes over, dim is dropped.
		expect(filterAll([`${ESC}[1;2;31mbar`], "dark")).toBe(`${ESC}[1;31mbar`);
		expect(filterAll([`${ESC}[1;2;31mbar`], "light")).toBe(`${ESC}[1;31mbar`);
	});
});

describe("createAnsiThemeFilter — 256-color foregrounds (light)", () => {
	it("rewrites pale indexed foreground to a darker truecolor", () => {
		const out = filterAll([`${ESC}[38;5;226mfoo`]);
		expect(out).toMatch(/^\x1b\[38;2;\d+;\d+;\d+mfoo$/);
		const [r, g, b] = out.match(/38;2;(\d+);(\d+);(\d+)/)!.slice(1).map(Number);
		expect(r).toBeLessThan(160);
		expect(g).toBeLessThan(160);
		expect(b).toBe(0);
	});
});

describe("createAnsiThemeFilter — opposite-polarity diff backgrounds", () => {
	it("replaces Codex GitHub-light backgrounds with dark diff colors", () => {
		expect(filterAll([`${ESC}[48;2;255;221;221mremoved`], "dark")).toBe(
			`${ESC}[48;2;63;37;42mremoved`,
		);
		expect(filterAll([`${ESC}[48;2;221;255;221madded`], "dark")).toBe(
			`${ESC}[48;2;36;61;46madded`,
		);
	});
});

describe("createAnsiThemeFilter — bg/reverse gating", () => {
	it("does not adjust fg while an explicit background is active (dark)", () => {
		const input = `${ESC}[44m${ESC}[38;2;51;51;51mfoo`;
		expect(filterAll([input], "dark")).toBe(input);
	});
});

describe("createAnsiThemeFilter — fg adjusted before a gating bg arrives", () => {
	// Claude Code's status-line branch pill emits fg *before* bg in separate
	// sequences: ESC[38;5;16m (pure black) then ESC[48;5;37m (teal). The fg
	// was already brightened by the time the gating bg arrives, leaving gray
	// on teal. The original fg must be restored when a bg that gates fg
	// adjustment opens with no text drawn in between.
	it("restores black indexed fg when a teal bg follows (Claude branch pill, dark)", () => {
		const out = filterAll([`${ESC}[38;5;16m${ESC}[48;5;37m pill `], "dark");
		expect(out).toBe(`${ESC}[38;2;153;153;153m${ESC}[48;5;37;38;5;16m pill `);
	});
});

describe("createAnsiThemeFilter — chunk boundaries", () => {
	it("rewrites a sequence split across two chunks", () => {
		const out = filterAll([`${ESC}[38;5;2`, `26mfoo`]);
		expect(out).toMatch(/^\x1b\[38;2;\d+;\d+;\d+mfoo$/);
	});

	it("holds back a bare trailing ESC across the chunk boundary", () => {
		// The ESC split from its `[2m` is reassembled, then the dim is emulated.
		const out = filterAll([`foo${ESC}`, `[2mbar`]);
		expect(out).toBe(`foo${ESC}[${LIGHT_DIM}mbar`);
	});
});
