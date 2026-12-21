import { describe, expect, it } from "vitest";
import { claudeStatusLineFastPath } from "../statusline-argv";

describe("claudeStatusLineFastPath", () => {
	it("takes exactly the two commands the app writes into Claude's settings", () => {
		expect(claudeStatusLineFastPath(["statusline"])).toEqual({ account: false });
		expect(claudeStatusLineFastPath(["statusline", "--account"])).toEqual({ account: true });
	});

	it("leaves every other spelling to the full router", () => {
		for (const argv of [
			[],
			["current"],
			["statusline", "agy"],
			["statusline", "--help"],
			["statusline", "--account=true"],
			["statusline", "--account", "--instance", "pid:1"],
			["--instance", "pid:1", "statusline"],
			["statusline", "--version"],
		]) {
			expect(claudeStatusLineFastPath(argv), argv.join(" ")).toBeNull();
		}
	});
});
