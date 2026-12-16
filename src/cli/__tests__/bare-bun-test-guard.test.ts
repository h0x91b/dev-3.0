import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { spawnSync } from "node:child_process";
import { join, resolve } from "node:path";
import { requireTestSandbox } from "../../../test-isolation";

const REPO_ROOT = resolve(__dirname, "../../..");
const STORES = ["projects.json", "virtual-projects.json", "settings.json"];
const TARGET = "src/cli/__tests__/import-current-session.test.ts";

function seededHome(): string {
	const home = mkdtempSync(join(requireTestSandbox(), "bare-bun-test-"));
	mkdirSync(join(home, ".dev3.0"), { recursive: true });
	for (const store of STORES) writeFileSync(join(home, ".dev3.0", store), `{"seed":"${store}"}`);
	return home;
}

describe("bare bun test guard", () => {
	// Each directory a developer may start `bun test` from has its own bunfig.toml.
	for (const cwd of [".", "src", "src/bun", "src/cli", "src/mainview"]) {
		it(`refuses to start from ${cwd} and leaves the stores alone`, () => {
			const home = seededHome();
			const target = resolve(REPO_ROOT, TARGET);
			const result = spawnSync("bun", ["test", target], {
				cwd: resolve(REPO_ROOT, cwd),
				env: { PATH: process.env.PATH, HOME: home },
				encoding: "utf8",
				timeout: 30_000,
			});

			expect(result.status).toBe(1);
			expect(result.stderr).toContain("skips the Vitest configs");
			for (const store of STORES) {
				expect(readFileSync(join(home, ".dev3.0", store), "utf8")).toBe(`{"seed":"${store}"}`);
			}
		});
	}

	it("still leaves the stores alone from a directory with no bunfig.toml", () => {
		const home = seededHome();
		const result = spawnSync("bun", ["test", resolve(REPO_ROOT, TARGET)], {
			cwd: resolve(REPO_ROOT, "src/cli/__tests__"),
			env: { PATH: process.env.PATH, HOME: home },
			encoding: "utf8",
			timeout: 30_000,
		});

		expect(result.status).not.toBe(0);
		for (const store of STORES) {
			expect(readFileSync(join(home, ".dev3.0", store), "utf8")).toBe(`{"seed":"${store}"}`);
		}
	});
});

describe("requireTestSandbox", () => {
	it("throws when no Vitest config set up the sandbox", () => {
		expect(() => requireTestSandbox({})).toThrow(/DEV3_TEST_ROOT is unset/);
	});

	it("throws when DEV3_TEST_ROOT is not a dev3-tests run root", () => {
		expect(() => requireTestSandbox({ DEV3_TEST_ROOT: "/home/me", HOME: "/home/me" })).toThrow(/not a dev3-tests run root/);
	});

	it("throws when HOME is real even though the dev3 home is redirected into the root", () => {
		const root = "/tmp/dev3-tests/abc/cli-1";
		expect(() => requireTestSandbox({ DEV3_TEST_ROOT: root, DEV3_HOME: `${root}/home/.dev3.0`, HOME: "/Users/me" }))
			.toThrow(/HOME resolved to \/Users\/me/);
	});

	it("throws for a sibling root that only shares a prefix", () => {
		const root = "/tmp/dev3-tests/abc/cli-1";
		expect(() => requireTestSandbox({ DEV3_TEST_ROOT: root, HOME: "/tmp/dev3-tests/abc/cli-12/home" })).toThrow(/outside the run root/);
	});

	it("returns the run root inside a configured sandbox", () => {
		expect(requireTestSandbox()).toBe(process.env.DEV3_TEST_ROOT?.trim().replaceAll("\\", "/"));
	});
});
