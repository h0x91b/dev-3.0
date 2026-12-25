import { describe, it, expect } from "vitest";
import { isExecutableConfigPath } from "../../shared/executable-config-files";

describe("isExecutableConfigPath", () => {
	it("marks every file dev3 or an agent executes on its own", () => {
		expect(isExecutableConfigPath(".dev3/config.json")).toBe(true);
		expect(isExecutableConfigPath(".dev3/config.local.json")).toBe(true);
		expect(isExecutableConfigPath(".mcp.json")).toBe(true);
		expect(isExecutableConfigPath(".claude/settings.json")).toBe(true);
		expect(isExecutableConfigPath(".claude/settings.local.json")).toBe(true);
		// Tolerates the ./ prefix and surrounding whitespace a diff may carry.
		expect(isExecutableConfigPath("./.dev3/config.json")).toBe(true);
		expect(isExecutableConfigPath("  .mcp.json  ")).toBe(true);
	});
});
