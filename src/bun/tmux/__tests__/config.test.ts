import { describe, it, expect, vi } from "vitest";

// Keep module-load side effects (Catppuccin plugin + themed config writes)
// out of the real filesystem sandbox noise; the content is asserted through
// the exported buildThemeConfig instead of intercepted writes.
vi.mock("../../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn: vi.fn(), error: vi.fn() }),
}));

import { readFileSync, writeFileSync } from "node:fs";

import { activeTmuxConfigPath, buildThemeConfig, setTmuxPaneDimming, tmuxConfigPath, TMUX_PANE_DIMMING_OPTION, writeTmuxConfigs } from "../config";

describe("buildThemeConfig", () => {
	it("selects the requested Catppuccin flavor and never sources the system or user tmux configs", () => {
		for (const flavor of ["mocha", "latte"] as const) {
			const config = buildThemeConfig(flavor);
			expect(config).toContain(`@catppuccin_flavor "${flavor}"`);
			expect(config).not.toContain("/etc/tmux.conf");
			expect(config).not.toContain("~/.tmux.conf");
			expect(config).not.toContain("~/.config/tmux/tmux.conf");
		}
	});

	// The regression: a second dev3 process imports this module with the default
	// (dimmed) preference and rewrites the shared files. The file THIS process
	// sources must still carry its own default.
	it("keeps an undimmed process's config intact when another process writes the dimmed default", () => {
		try {
			setTmuxPaneDimming(false);
			writeTmuxConfigs();
			const mine = activeTmuxConfigPath();
			writeFileSync(tmuxConfigPath("dark", true), buildThemeConfig("mocha", true));
			expect(readFileSync(mine, "utf-8")).toContain(`set -goq ${TMUX_PANE_DIMMING_OPTION} off`);
		} finally {
			setTmuxPaneDimming(true);
			writeTmuxConfigs();
		}
	});
});

