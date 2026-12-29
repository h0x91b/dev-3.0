import { describe, expect, it } from "vitest";
import { parseHex, wcagRatio, type RGB } from "../../contrast-check";
import { LIGHT_TERMINAL_THEME } from "../../terminal-themes";
import { plainStyle } from "../../utils/ansi-to-html";
import { logStyle } from "../log-ink";

const rgb = (value: unknown) => String(value).match(/\d+/g)!.map(Number) as RGB;

describe("log colours", () => {
	it("stay readable in both themes, on the panel and on a background of their own", () => {
		for (const [theme, surface] of [["dark", "6 9 22"], ["light", "235 239 250"]]) {
			document.documentElement.dataset.theme = theme;
			document.documentElement.style.setProperty("--surface-base", surface);
			for (const color of [0, 3, 7, 8, 11, 15, 16, 226, 231, [20, 20, 40], [250, 250, 200]] as const) {
				const look = logStyle({ ...plainStyle(), fg: color }, theme)!;
				expect(wcagRatio(rgb(look.css.color), rgb(surface)), `${theme} ${color}`).toBeGreaterThanOrEqual(4.5);
				const badge = logStyle({ ...plainStyle(), bg: color }, theme)!;
				expect(wcagRatio(rgb(badge.css.color), rgb(badge.css.backgroundColor)), `${theme} on ${color}`).toBeGreaterThanOrEqual(4.5);
			}
		}
		// A colour that is readable already is left alone.
		expect(rgb(logStyle({ ...plainStyle(), fg: 4 }, "light")!.css.color)).toEqual(parseHex(LIGHT_TERMINAL_THEME.blue));
	});
});
