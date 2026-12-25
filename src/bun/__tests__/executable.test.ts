import { describe, expect, it } from "vitest";
import { binaryPathMatchesCommand, brokenCustomPath, enforcedCustomBinaryPaths, staleCustomPath } from "../executable";

describe("binaryPathMatchesCommand", () => {
	it("rejects another binary, directories, empty names and non-launcher suffixes", () => {
		for (const [path, command] of [
			["/Users/x/.local/bin/claude", "claude-codex"],
			["/usr/local/bin/claude-codex", "claude"],
			["/opt/homebrew/bin/", "claude"],
			["", "claude"],
			["/usr/bin/claude", ""],
			["/usr/local/bin/claude.bak", "claude"],
			["/usr/local/bin/claude.sh", "claude"],
		]) {
			expect(binaryPathMatchesCommand(path, command), `${path} ~ ${command}`).toBe(false);
		}
	});
});

describe("stale pre-strict custom paths", () => {
	const gone = "/definitely/gone/claude";

	it("a gone path chosen strictly is broken, never stale", () => {
		const settings = { agentCustomBinaryPaths: { a: gone }, strictAgentCustomBinaryPaths: { a: gone } };
		expect(staleCustomPath("a", settings)).toBeNull();
		expect(brokenCustomPath("a", enforcedCustomBinaryPaths(settings))).toBe(gone);
	});
});
