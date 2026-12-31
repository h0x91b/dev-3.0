import { mkdirSync, mkdtempSync, rmSync, symlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { claimThanksPage, type ThanksPageLaunch } from "../thanks-page";

let root: string;
const open = vi.fn<(url: string) => boolean>();

function launch(over: Partial<ThanksPageLaunch> = {}): ThanksPageLaunch {
	return {
		freshDataHome: true,
		dev3Home: join(root, ".dev3.0"),
		buildChannel: "stable",
		platform: "darwin",
		env: { HOME: "/Users/someone" },
		accountHome: "/Users/someone",
		optedOut: () => false,
		open,
		...over,
	};
}

beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "thanks-"));
	open.mockReset().mockReturnValue(true);
});

afterEach(() => {
	vi.unstubAllEnvs();
	rmSync(root, { recursive: true, force: true });
});

describe("the first-launch thanks page", () => {
	it("goes to one of two simultaneous starts, once, and a failing browser is not retried", () => {
		open.mockImplementation(() => { throw new Error("no browser"); });
		const first = claimThanksPage(launch({ platform: "win32", env: { HOME: "C:/Users/A" }, accountHome: "c:/users/a" }));
		const second = claimThanksPage(launch());
		first?.();
		first?.();

		expect(second).toBeNull();
		expect(open.mock.calls).toEqual([["https://dev3.h0x91b.com/thanks/?from=app&os=windows"]]);
		expect(claimThanksPage(launch())).toBeNull();
	});

	it.each([
		["an existing data folder without the claim", (home: string) => mkdirSync(home)],
		["a data folder link whose disk is gone", (home: string) => symlinkSync(join(root, "gone"), home)],
	])("is never claimed over %s", async (_name, prepare) => {
		const home = join(root, ".dev3.0");
		prepare(home);
		vi.stubEnv("DEV3_HOME", home);
		vi.resetModules();
		const { freshDataHome } = await import("../paths");

		expect(claimThanksPage(launch({ freshDataHome }))).toBeNull();
	});

	it.each<[string, Partial<ThanksPageLaunch>]>([
		["a dev build", { buildChannel: "dev" }],
		["a CI job", { env: { HOME: "/Users/someone", CI: "true" } }],
		["an agent's launch", { env: { HOME: "/Users/someone", DEV3_TASK_ID: "t" } }],
		["a redirected home", { env: { HOME: "/Users/someone/sandbox" } }],
		["an opted-out launch", { optedOut: () => true }],
		["Linux with no display", { platform: "linux" }],
	])("is not claimed by %s", (_name, over) => {
		expect(claimThanksPage(launch(over))).toBeNull();
	});

	it("is not sent when an opt-out appears before the send", () => {
		let optedOut = false;
		const send = claimThanksPage(launch({ optedOut: () => optedOut }));
		optedOut = true;
		send?.();

		expect(open).not.toHaveBeenCalled();
	});
});
