import { useSyncExternalStore } from "react";
import { getThemeSnapshot, subscribeToTheme } from "../../components/stats/useChartColors";
import type { ChartPalette } from "./echarts-option";

/** Chart token name → the app's CSS custom property holding its `r g b` triplet. */
/** The Artifact shell's chart face (`CHART_FONT` in app.js): a figure keeps it even in a mono-set conversation. */
export const CHART_FONT = '-apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif';

const TOKENS: Readonly<Record<string, string>> = {
	"viz-1": "--viz-1",
	"viz-2": "--viz-2",
	"viz-3": "--viz-3",
	"viz-4": "--viz-4",
	"viz-5": "--viz-5",
	"viz-6": "--viz-6",
	accent: "--accent",
	success: "--success",
	warning: "--warning",
	danger: "--danger",
	text: "--text-primary",
	"text-2": "--text-secondary",
	"text-3": "--text-tertiary",
	muted: "--text-muted",
	border: "--border-default",
	"border-2": "--border-active",
	base: "--surface-base",
	surface: "--surface-raised",
	"surface-2": "--surface-overlay",
	elevated: "--surface-elevated",
};

// Dark-theme values, only for environments without the stylesheet (happy-dom tests).
const FALLBACK: Readonly<Record<string, string>> = {
	"--viz-1": "139 184 250", "--viz-2": "194 163 250", "--viz-3": "251 134 220", "--viz-4": "231 169 42", "--viz-5": "49 210 177", "--viz-6": "250 153 115",
	"--accent": "68 150 255", "--success": "63 223 126", "--warning": "240 210 78", "--danger": "255 137 135",
	"--text-primary": "215 212 206", "--text-secondary": "180 176 168", "--text-tertiary": "172 167 159", "--text-muted": "120 128 140",
	"--border-default": "32 38 55", "--border-active": "95 107 135", "--surface-base": "6 9 22", "--surface-raised": "14 19 33", "--surface-overlay": "27 33 48", "--surface-elevated": "21 27 43",
};

/** The palette as the document resolves it right now. Read again whenever the theme snapshot changes. */
export function readChartPalette(): ChartPalette {
	const style = typeof document === "undefined" ? null : getComputedStyle(document.documentElement);
	return Object.fromEntries(Object.entries(TOKENS).map(([name, cssVar]) => [name, style?.getPropertyValue(cssVar).trim() || FALLBACK[cssVar]]));
}

/** Theme, palette and beige tone in one string: a change means every chart re-reads its colours. */
export function useChartThemeKey(): string {
	return useSyncExternalStore(subscribeToTheme, getThemeSnapshot, () => "dark:");
}

/** The chat text scale a chart sits under (`--dev3-text-scale`, set by the conversation), 1 outside it. */
export function readTextScale(element: Element): number {
	const value = parseFloat(getComputedStyle(element).getPropertyValue("--dev3-text-scale"));
	return Number.isFinite(value) && value > 0 ? value : 1;
}

/** `r g b` → a solid colour mixed `amount` of the way from `a` to `b`, for libraries that need opaque fills. */
export function mixTriplets(a: string, b: string, amount: number): string {
	const pa = a.trim().split(/\s+/).map(Number);
	const pb = b.trim().split(/\s+/).map(Number);
	const channel = (i: number) => Math.round((pa[i] ?? 0) + ((pb[i] ?? 0) - (pa[i] ?? 0)) * amount);
	return `rgb(${channel(0)}, ${channel(1)}, ${channel(2)})`;
}

export function tripletColor(triplet: string): string {
	return `rgb(${triplet.trim().split(/\s+/).join(", ")})`;
}

/** Relative luminance of an `r g b` triplet, to pick legible ink on a filled shape. */
export function luminance(triplet: string): number {
	const [r, g, b] = triplet.trim().split(/\s+/).map((v) => {
		const c = Number(v) / 255;
		return c <= 0.03928 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
	});
	return 0.2126 * r + 0.7152 * g + 0.0722 * b;
}
