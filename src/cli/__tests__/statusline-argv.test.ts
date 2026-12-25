import { describe, expect, it } from "vitest";
import { claudeStatusLineFastPath } from "../statusline-argv";

describe("claudeStatusLineFastPath", () => {
	it("takes exactly the three commands the app writes into Claude's settings", () => {
		expect(claudeStatusLineFastPath(["statusline"])).toBe("usage");
		expect(claudeStatusLineFastPath(["statusline", "--account"])).toBe("account");
		expect(claudeStatusLineFastPath(["statusline", "--capture-only"])).toBe("hidden");
	});
});
