import { rmSync } from "node:fs";
import { afterAll, describe, expect, it } from "vitest";
import { DEV_BUILD_CHANNEL, MANAGED_CLI_OPT_IN_ENV, mayWriteManagedCli } from "../managed-cli-guard";

const DEV3_HOME = "/Users/x/.dev3.0";

function verdict(over: Partial<Parameters<typeof mayWriteManagedCli>[0]> = {}) {
	return mayWriteManagedCli({
		buildChannel: "canary",
		execPath: "/opt/homebrew/Cellar/dev3/1.48.1/libexec/dev3",
		dev3Home: DEV3_HOME,
		platform: "darwin",
		env: {},
		...over,
	});
}

describe("mayWriteManagedCli", () => {
	it("refuses a dev-channel build — the `bun run dev` bundle", () => {
		const v = verdict({ buildChannel: DEV_BUILD_CHANNEL });
		expect(v.write).toBe(false);
		expect(v.why).toContain("not an install");
	});

	it("refuses a source run, where execPath is the bun binary", () => {
		const v = verdict({ buildChannel: null, execPath: "/opt/homebrew/Cellar/bun/1.3.14/bin/bun" });
		expect(v.write).toBe(false);
		expect(v.why).toContain("running from source");
	});

	it("does NOT refuse the installed app's own bundled bun — a known channel decides first", () => {
		// The desktop app's main process IS a `bun` binary inside the bundle. If the
		// source check ran before the channel check, this guard would break the app
		// it exists to protect.
		expect(verdict({ buildChannel: "canary", execPath: "/Applications/dev-3.0.app/Contents/MacOS/bun" }).write).toBe(
			true,
		);
	});

	it("does not let the opt-in resurrect a source run — bun is not a CLI", () => {
		const v = verdict({
			buildChannel: null,
			execPath: "/opt/homebrew/Cellar/bun/1.3.14/bin/bun",
			env: { [MANAGED_CLI_OPT_IN_ENV]: "1" },
		});
		expect(v.write).toBe(false);
		expect(v.why).toContain("running from source");
	});
});

const roots: string[] = [];

afterAll(() => {
	for (const root of roots) rmSync(root, { recursive: true, force: true });
});

