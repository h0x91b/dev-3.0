import { describe, it, expect } from "vitest";
import { resolveMakeCommand } from "../makefile";

describe("resolveMakeCommand", () => {
	it("rejects shell-meta in target names", () => {
		expect(() => resolveMakeCommand("test; rm -rf /")).toThrow(/invalid/);
		expect(() => resolveMakeCommand("test`whoami`")).toThrow(/invalid/);
		expect(() => resolveMakeCommand("test$(echo)")).toThrow(/invalid/);
	});
});
