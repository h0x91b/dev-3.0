import { mkdirSync, rmSync, writeFileSync } from "node:fs";
import { afterEach, beforeEach, expect, it } from "vitest";
import { applyProfileEdit, emptyUserProfile, type UserProfile } from "../../shared/user-profile";
import { withUserProfile } from "../user-profile-section";

const HOME = `${process.env.DEV3_TEST_ROOT}/user-profile-section`;
const CHECK = "Before every reply to the user, silently check it against this profile.";
const store = (profile: UserProfile) => writeFileSync(`${HOME}/user-profile.json`, JSON.stringify(profile));

beforeEach(() => mkdirSync(HOME, { recursive: true }));
afterEach(() => rmSync(HOME, { recursive: true, force: true }));

// The agy and Copilot session hooks hand their agent the profile through this.
it("asks a hook-fed agent to check its replies only while the profile holds something", () => {
	const filled = applyProfileEdit(emptyUserProfile(), { type: "preferences", preferences: { tables: true } }, 0, "");
	expect(withUserProfile("protocol", null, HOME)).toBe("protocol");
	store(filled);
	expect(withUserProfile("protocol", null, HOME).split(CHECK)).toHaveLength(2);
	store({ ...filled, enabled: false });
	expect(withUserProfile("protocol", null, HOME)).toBe("protocol");
});
