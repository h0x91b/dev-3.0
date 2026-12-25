import { describe, it, expect } from "vitest";
import { resolveRunnerCommand } from "../package-scripts";

describe("resolveRunnerCommand", () => {
	it("rejects shell-meta in script names", () => {
		expect(() => resolveRunnerCommand("bun", "dev; rm -rf /")).toThrow(/invalid/);
		expect(() => resolveRunnerCommand("bun", "dev`whoami`")).toThrow(/invalid/);
		expect(() => resolveRunnerCommand("bun", "dev$(echo)")).toThrow(/invalid/);
	});
});
