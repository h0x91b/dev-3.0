import { describe, expect, it } from "vitest";
import { getInitialThemeState, readBeigeTone, saveBeigeTone } from "../theme-bootstrap";

describe("getInitialThemeState", () => {
	it("prefers the injected remote theme over stale browser storage", () => {
		expect(
			getInitialThemeState({
				localStorageTheme: "dark",
				injectedTheme: "light",
				injectedResolvedTheme: "light",
				prefersDark: false,
			}),
		).toEqual({
			preference: "light",
			resolved: "light",
		});
	});

	it("falls back to localStorage after injected state is cleared (OS theme change scenario)", () => {
		// Simulates what happens when the user manually picks a theme after remote page load,
		// then the OS switches modes. By that point injectedTheme has been consumed (set to
		// undefined) so localStorage must win — otherwise the user's choice gets overwritten.
		expect(
			getInitialThemeState({
				localStorageTheme: "dark",
				injectedTheme: undefined,
				injectedResolvedTheme: undefined,
				prefersDark: true,
			}),
		).toEqual({
			preference: "dark",
			resolved: "dark",
		});
	});
});

describe("applyBeigeTone", () => {
	it("prefers the host's injected tone over this browser's stale cache", () => {
		saveBeigeTone({ depth: 0.1, warmth: 0.1 });
		(window as unknown as { __DEV3_INITIAL_BEIGE_TONE__?: unknown }).__DEV3_INITIAL_BEIGE_TONE__ = { depth: 0.7, warmth: 0.2 };
		expect(readBeigeTone()).toEqual({ depth: 0.7, warmth: 0.2 });
		delete (window as unknown as { __DEV3_INITIAL_BEIGE_TONE__?: unknown }).__DEV3_INITIAL_BEIGE_TONE__;
		localStorage.removeItem("dev3-beige-tone");
	});
});
