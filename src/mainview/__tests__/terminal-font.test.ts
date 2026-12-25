import { beforeEach, describe, expect, it, vi, afterEach } from "vitest";
import { applyTerminalFontFamily, applyTerminalFontSize, bootstrapTerminalFont, BUNDLED_TERMINAL_FONTS, terminalFontScale, getTerminalFontFamily, getTerminalFontSize, MAX_TERMINAL_FONT_SIZE, MIN_TERMINAL_FONT_SIZE, terminalFontStack } from "../terminal-font";

beforeEach(() => {
	localStorage.clear();
	bootstrapTerminalFont();
});

afterEach(() => vi.restoreAllMocks());

describe("terminalFontStack", () => {
	it("cannot break out of the CSS font-family value", () => {
		// A family name reaches the terminal as a raw CSS token, so a quote or a
		// semicolon in it would end the declaration and let the rest be anything.
		const stack = terminalFontStack("Evil'; color: red; font-family: X");
		expect(stack.startsWith("'Evil color: red font-family: X'")).toBe(true);
		expect(stack).not.toContain(";");
	});
});

describe("persistence and clamping", () => {
	it("keeps a saved family and size across a reload", () => {
		applyTerminalFontFamily("Iosevka");
		applyTerminalFontSize(20);
		bootstrapTerminalFont();
		expect(getTerminalFontFamily()).toBe("Iosevka");
		expect(getTerminalFontSize()).toBe(20);
	});

	it("clamps a size out of range instead of shipping an unreadable terminal", () => {
		applyTerminalFontSize(999);
		expect(getTerminalFontSize()).toBe(MAX_TERMINAL_FONT_SIZE);
		applyTerminalFontSize(1);
		expect(getTerminalFontSize()).toBe(MIN_TERMINAL_FONT_SIZE);
	});
});

describe("no bundled font is ever wider than the reference", () => {
	it("every bundled scale shrinks or leaves alone, never enlarges", () => {
		// Wider than the reference silently steals columns from a terminal the user
		// already sized by eye; narrower costs nothing. So the rule is one-directional.
		for (const font of BUNDLED_TERMINAL_FONTS) {
			expect(font.scale).toBeGreaterThan(0.9);
			expect(font.scale).toBeLessThanOrEqual(1);
		}
	});

	it("measures a font the user typed and pulls it in when it renders wide", () => {
		// Not bundled, so there is no constant to read: the rule has to hold for a
		// locally installed font too, or "never wider" is only true for our own list.
		const ctx = {
			font: "",
			measureText: () => ({ width: ctx.font.includes("Fat Mono") ? 200 : 100 }),
		};
		vi.spyOn(document, "createElement").mockImplementation(((tag: string) =>
			tag === "canvas" ? { getContext: () => ctx } : document.body) as never);
		expect(terminalFontScale("Fat Mono")).toBeCloseTo(0.5, 5);
	});

	it("never shrinks a typed font it could not measure", () => {
		vi.spyOn(document, "createElement").mockImplementation((() => ({ getContext: () => null })) as never);
		expect(terminalFontScale("Unmeasurable Mono")).toBe(1);
	});
});
