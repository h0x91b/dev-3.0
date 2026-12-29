import { describe, expect, it } from "vitest";
import { planShortcuts, type ShortcutState } from "../shortcut-plan";

const IDENTIFIER = "dev3.electrobun.dev";
const LAUNCHER = "C:\\Users\\user\\AppData\\Local\\dev3.electrobun.dev\\stable\\app\\bin\\launcher.exe";
const ZIP_LAUNCHER = "C:\\Users\\user\\Downloads\\dev-3.0\\bin\\launcher.exe";
const FOREIGN = "C:\\Program Files\\Other App\\other.exe";
const LNK = "C:\\Users\\user\\Desktop\\dev3.lnk";
const FORMER_LNK = "C:\\Users\\user\\Desktop\\dev-3.0 (stable).lnk";

function plan(found: { now?: string; former?: string }, state: ShortcutState = {}) {
	const site = { slot: "desktop" as const, path: LNK, existingTarget: found.now ?? null, former: { path: FORMER_LNK, target: found.former ?? null } };
	const [{ kind, path }] = planShortcuts({ sites: [site], launcherPath: LAUNCHER, state, identifier: IDENTIFIER });
	return { kind, path };
}

describe("planShortcuts", () => {
	it("leaves one shortcut where dev3 had written one under its former name", () => {
		const record = { desktop: { path: FORMER_LNK, target: ZIP_LAUNCHER } };
		expect(plan({ former: ZIP_LAUNCHER }, record)).toEqual({ kind: "rename", path: LNK });
		expect(plan({ former: ZIP_LAUNCHER, now: LAUNCHER }, record)).toEqual({ kind: "rename", path: LNK });
	});

	it("never replaces or deletes a shortcut that opens something else", () => {
		expect(plan({ now: FOREIGN }).kind).toBe("skip");
		// Not renamed: the former file stays where it is.
		expect(plan({ former: FOREIGN })).toEqual({ kind: "create", path: LNK });
		// `dev3` is taken, so ours lives on under its former name.
		expect(plan({ former: ZIP_LAUNCHER, now: FOREIGN }, { desktop: { path: FORMER_LNK, target: ZIP_LAUNCHER } })).toEqual({ kind: "repair", path: FORMER_LNK });
	});

	it("does not bring back a shortcut the user removed, whoever wrote it", () => {
		expect(plan({}, { desktop: { path: FORMER_LNK, target: LAUNCHER } }).kind).toBe("skip");
		// The installer wrote this one: dev3 records it, so its removal is noticed later.
		expect(plan({ now: LAUNCHER }).kind).toBe("adopt");
		expect(plan({}, { desktop: { path: LNK, target: LAUNCHER } }).kind).toBe("skip");
	});
});
