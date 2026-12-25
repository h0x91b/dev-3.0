import { describe, expect, it } from "vitest";
import { planShortcuts, type ShortcutSite, type ShortcutState } from "../shortcut-plan";

const IDENTIFIER = "dev3.electrobun.dev";
const LAUNCHER = "C:\\Users\\user\\AppData\\Local\\dev3.electrobun.dev\\canary\\app\\bin\\launcher.exe";
const DESKTOP_LNK = "C:\\Users\\user\\Desktop\\dev-3.0 (Canary).lnk";

function plan(sites: ShortcutSite[], state: ShortcutState = {}) {
	return planShortcuts({ sites, launcherPath: LAUNCHER, state, identifier: IDENTIFIER });
}

describe("planShortcuts", () => {
	it("does not clobber somebody else's shortcut with the same name", () => {
		const foreign = "C:\\Program Files\\Other App\\other.exe";
		const [action] = plan([{ slot: "desktop", path: DESKTOP_LNK, existingTarget: foreign }]);
		expect(action.kind).toBe("skip");
		expect(action.reason).toContain("unrelated");
	});
});

