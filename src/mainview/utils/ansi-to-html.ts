/**
 * Lightweight ANSI escape code → HTML converter.
 *
 * Handles:
 * - SGR codes (bold, dim, italic, underline, inverse, strikethrough)
 * - Standard 8 colors + bright variants (30-37, 40-47, 90-97, 100-107)
 * - 256-color palette (38;5;N / 48;5;N)
 * - 24-bit true color (38;2;R;G;B / 48;2;R;G;B)
 * - Reset (code 0)
 * - Strips all other escape sequences (cursor movement, OSC, etc.)
 */

const STANDARD_COLORS = [
	"#000000", "#cc0000", "#4e9a06", "#c4a000",
	"#3465a4", "#75507b", "#06989a", "#d3d7cf",
];

const BRIGHT_COLORS = [
	"#555753", "#ef2929", "#8ae234", "#fce94f",
	"#729fcf", "#ad7fa8", "#34e2e2", "#eeeeec",
];

/** A palette index (0-15 are the theme's to pick), or a fixed colour. */
export type AnsiColor = number | readonly [number, number, number];

/** The fixed colour of an index from 16 up. */
export function paletteRgb(n: number): readonly [number, number, number] {
	if (n < 232) {
		// 6x6x6 color cube
		const idx = n - 16;
		const r = Math.floor(idx / 36);
		const g = Math.floor((idx % 36) / 6);
		const b = idx % 6;
		const toHex = (v: number) => (v === 0 ? 0 : 55 + v * 40);
		return [toHex(r), toHex(g), toHex(b)];
	}
	// Grayscale ramp (232-255)
	const level = 8 + (n - 232) * 10;
	return [level, level, level];
}

function cssColor(color: AnsiColor): string {
	if (typeof color !== "number") return `rgb(${color.join(",")})`;
	if (color < 8) return STANDARD_COLORS[color];
	if (color < 16) return BRIGHT_COLORS[color - 8];
	return cssColor(paletteRgb(color));
}

/** A colour of the program's own: a missing or absurd number would be no colour at all. */
function indexed(code: number): number {
	return Math.min(255, Math.max(0, Math.floor(code) || 0));
}

/** The text styles in force at one point of a stream. */
export interface AnsiStyle {
	bold: boolean;
	dim: boolean;
	italic: boolean;
	underline: boolean;
	inverse: boolean;
	strikethrough: boolean;
	fg: AnsiColor | null;
	bg: AnsiColor | null;
}

export function plainStyle(): AnsiStyle {
	return {
		bold: false, dim: false, italic: false,
		underline: false, inverse: false, strikethrough: false,
		fg: null, bg: null,
	};
}

function stateToStyle(s: AnsiStyle): string {
	const parts: string[] = [];
	const fg = s.inverse ? s.bg : s.fg;
	const bg = s.inverse ? s.fg : s.bg;
	if (fg !== null) parts.push(`color:${cssColor(fg)}`);
	if (bg !== null) parts.push(`background:${cssColor(bg)}`);
	if (s.bold) parts.push("font-weight:bold");
	if (s.dim) parts.push("opacity:0.5");
	if (s.italic) parts.push("font-style:italic");
	if (s.underline) parts.push("text-decoration:underline");
	if (s.strikethrough) parts.push("text-decoration:line-through");
	return parts.join(";");
}

function escapeHtml(text: string): string {
	return text
		.replace(/&/g, "&amp;")
		.replace(/</g, "&lt;")
		.replace(/>/g, "&gt;");
}

function parseSgr(codes: number[], state: AnsiStyle): void {
	let i = 0;
	while (i < codes.length) {
		const c = codes[i];
		if (c === 0) {
			Object.assign(state, plainStyle());
		} else if (c === 1) {
			state.bold = true;
		} else if (c === 2) {
			state.dim = true;
		} else if (c === 3) {
			state.italic = true;
		} else if (c === 4) {
			state.underline = true;
		} else if (c === 7) {
			state.inverse = true;
		} else if (c === 9) {
			state.strikethrough = true;
		} else if (c === 22) {
			state.bold = false;
			state.dim = false;
		} else if (c === 23) {
			state.italic = false;
		} else if (c === 24) {
			state.underline = false;
		} else if (c === 27) {
			state.inverse = false;
		} else if (c === 29) {
			state.strikethrough = false;
		} else if (c >= 30 && c <= 37) {
			state.fg = c - 30;
		} else if (c === 38) {
			// Extended foreground
			if (codes[i + 1] === 5 && codes[i + 2] !== undefined) {
				state.fg = indexed(codes[i + 2]);
				i += 2;
			} else if (codes[i + 1] === 2 && codes[i + 4] !== undefined) {
				state.fg = [indexed(codes[i + 2]), indexed(codes[i + 3]), indexed(codes[i + 4])];
				i += 4;
			}
		} else if (c === 39) {
			state.fg = null;
		} else if (c >= 40 && c <= 47) {
			state.bg = c - 40;
		} else if (c === 48) {
			// Extended background
			if (codes[i + 1] === 5 && codes[i + 2] !== undefined) {
				state.bg = indexed(codes[i + 2]);
				i += 2;
			} else if (codes[i + 1] === 2 && codes[i + 4] !== undefined) {
				state.bg = [indexed(codes[i + 2]), indexed(codes[i + 3]), indexed(codes[i + 4])];
				i += 4;
			}
		} else if (c === 49) {
			state.bg = null;
		} else if (c >= 90 && c <= 97) {
			state.fg = c - 90 + 8;
		} else if (c >= 100 && c <= 107) {
			state.bg = c - 100 + 8;
		}
		i++;
	}
}

// Matches CSI SGR sequences: ESC [ ... m. The parameter class allows `:` so the
// ITU / kitty "colon form" (e.g. `38:5:196`, `4:3`) is matched and consumed here
// rather than leaking through OTHER_ESC_RE as visible text.
const SGR_RE = /\x1b\[([0-9;:]*)m/g;
// Matches all other escape sequences (CSI, OSC, etc.) to strip them. `:` is
// allowed in the CSI parameter class for the same colon-form reason; SGR ('m')
// is excluded by the terminator class so it stays with SGR_RE above.
const OTHER_ESC_RE = /\x1b(?:\[[0-9;?:]*[A-Za-ln-z]|\][^\x07\x1b]*(?:\x07|\x1b\\)|\([A-Za-z])/g;

/**
 * Expand a raw SGR parameter string into the flat numeric-code array that
 * parseSgr expects. Semicolon-separated params pass through as-is; colon-form
 * sub-parameters are normalized so the existing 38/48 extended-color handling
 * (which reads the following codes) keeps working:
 *   - `38:5:196`      → [38, 5, 196]
 *   - `38:2::255:0:0` → [38, 2, 255, 0, 0]   (empty colorspace slot dropped)
 *   - `4:3` / `4:0`   → [4] / [24]           (underline style on / off)
 */
function expandSgrCodes(raw: string): number[] {
	if (raw === "") return [0];
	const out: number[] = [];
	for (const token of raw.split(";")) {
		if (!token.includes(":")) {
			out.push(Number(token));
			continue;
		}
		const subs = token.split(":");
		const head = Number(subs[0]);
		if (head === 38 || head === 48) {
			// Extended color colon-form: keep the numeric sub-params, drop the
			// empty colorspace-id slot that `38:2::r:g:b` carries.
			for (const s of subs) {
				if (s !== "") out.push(Number(s));
			}
		} else if (head === 4) {
			// Colon-form underline style: `4:0` turns it off, any other style on.
			out.push(subs[1] === "0" ? 24 : 4);
		} else {
			// Unknown colon-form attribute: keep the base code, ignore sub-params.
			out.push(head);
		}
	}
	return out;
}

export interface AnsiRun {
	text: string;
	style: AnsiStyle;
}

/** Splits text into runs of one style, going on from `from`; every escape that is not a colour or a style is dropped. */
export function parseAnsi(input: string, from: AnsiStyle = plainStyle()): { runs: AnsiRun[]; style: AnsiStyle } {
	const text = input.replace(OTHER_ESC_RE, "");
	const style = { ...from };
	const runs: AnsiRun[] = [];
	let lastIndex = 0;
	for (const match of text.matchAll(SGR_RE)) {
		if (match.index > lastIndex) runs.push({ text: text.slice(lastIndex, match.index), style: { ...style } });
		// Both `;` and colon-form `:` sub-parameters.
		parseSgr(expandSgrCodes(match[1]), style);
		lastIndex = match.index + match[0].length;
	}
	if (lastIndex < text.length) runs.push({ text: text.slice(lastIndex), style: { ...style } });
	return { runs, style };
}

export function ansiToHtml(input: string): string {
	return parseAnsi(input).runs.map((run) => {
		const css = stateToStyle(run.style);
		return css ? `<span style="${css}">${escapeHtml(run.text)}</span>` : escapeHtml(run.text);
	}).join("");
}
