import { useSyncExternalStore, type CSSProperties } from "react";
import { parseHex, parseRgbTriple, wcagRatio, type RGB } from "../contrast-check";
import { terminalThemeFor } from "../terminal-themes";
import { paletteRgb, type AnsiColor, type AnsiStyle } from "../utils/ansi-to-html";

const READABLE = 4.5;
const WHITE: RGB = [255, 255, 255];
const BLACK: RGB = [0, 0, 0];
const THEME_ATTRIBUTES = ["data-theme", "data-palette", "data-beige-tone"];

const themeKey = () => THEME_ATTRIBUTES.map((name) => document.documentElement.getAttribute(name) ?? "").join(" ");

/** Changes with the app's theme, so text drawn with `logStyle` is drawn again. */
export function useLogTheme(): string {
	return useSyncExternalStore((onChange) => {
		const observer = new MutationObserver(onChange);
		observer.observe(document.documentElement, { attributes: true, attributeFilter: THEME_ATTRIBUTES });
		return () => observer.disconnect();
	}, themeKey);
}

interface Inks {
	theme: string;
	palette: RGB[];
	surface: RGB;
	text: RGB;
	readable: Map<string, RGB>;
}
let inks: Inks | null = null;

function currentInks(theme: string): Inks {
	if (inks?.theme === theme) return inks;
	const css = getComputedStyle(document.documentElement);
	const triple = (name: string, otherwise: RGB): RGB => {
		const value = css.getPropertyValue(name).trim();
		return value ? parseRgbTriple(value) : otherwise;
	};
	const dark = document.documentElement.dataset.theme !== "light";
	const p = terminalThemeFor(dark ? "dark" : "light");
	inks = {
		theme,
		palette: [
			p.black, p.red, p.green, p.yellow, p.blue, p.magenta, p.cyan, p.white,
			p.brightBlack, p.brightRed, p.brightGreen, p.brightYellow, p.brightBlue, p.brightMagenta, p.brightCyan, p.brightWhite,
		].map(parseHex),
		surface: triple("--surface-base", dark ? BLACK : WHITE),
		text: triple("--text-secondary", dark ? WHITE : BLACK),
		readable: new Map(),
	};
	return inks;
}

/** The colour itself, or as little of white or black mixed in as makes it readable on `ground`. */
function readableOn(from: Inks, color: RGB, ground: RGB): RGB {
	const key = `${color} ${ground}`;
	const known = from.readable.get(key);
	if (known) return known;
	const toward = wcagRatio(WHITE, ground) > wcagRatio(BLACK, ground) ? WHITE : BLACK;
	let ink = color;
	for (let part = 0.1; wcagRatio(ink, ground) < READABLE && part <= 1.01; part += 0.1) {
		ink = color.map((channel, i) => Math.round(channel + (toward[i] - channel) * Math.min(1, part))) as RGB;
	}
	// A log of truecolour gradients must not grow this without end.
	if (from.readable.size > 2000) from.readable.clear();
	from.readable.set(key, ink);
	return ink;
}

const css = (color: RGB) => `rgb(${color.join(" ")})`;

/** How a styled run of a log looks in the current theme, always readable; null for plain text. */
export function logStyle(style: AnsiStyle, theme: string): { className: string; css: CSSProperties } | null {
	const from = currentInks(theme);
	const rgb = (color: AnsiColor): RGB => (typeof color !== "number" ? [...color] : color < 16 ? from.palette[color] : [...paletteRgb(color)]);
	const fg = style.fg === null ? null : rgb(style.fg);
	const bg = style.bg === null ? null : rgb(style.bg);
	const ground = style.inverse ? (fg ?? from.text) : bg;
	const ink = style.inverse ? (bg ?? from.surface) : fg;
	const out: CSSProperties = {};
	if (ground) {
		out.backgroundColor = css(ground);
		out.color = css(readableOn(from, ink ?? from.text, ground));
	} else if (ink) out.color = css(readableOn(from, ink, from.surface));
	const className = [
		style.bold && "font-semibold",
		// Dim over a colour would take back the contrast it was just given.
		style.dim && !ground && !ink && "text-fg-3",
		style.italic && "italic",
		(style.underline || style.strikethrough) && [style.underline && "underline", style.strikethrough && "line-through"].filter(Boolean).join(" "),
	].filter(Boolean).join(" ");
	return className || out.color ? { className, css: out } : null;
}
