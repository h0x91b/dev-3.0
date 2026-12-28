import { mkdirSync, mkdtempSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestPrograms } from "../harness/__tests__/test-programs";
import { spawnThreadOn } from "../spawn-thread";

const programs = new TestPrograms();
let root = "";

beforeAll(async () => {
	root = realpathSync(mkdtempSync(join(tmpdir(), "dev3-spawn-thread-")));
	mkdirSync(join(root, ".dev3.0"));
	await programs.run("git", ["init", "-q", root], { env: { ...process.env, HOME: root } });
});
afterAll(async () => {
	await programs.stop();
	rmSync(root, { recursive: true, force: true });
});

it("is on for Canary and dev, off in stable, and never on Windows", () => {
	expect([spawnThreadOn("canary", undefined, "darwin"), spawnThreadOn("dev", undefined, "linux"), spawnThreadOn("stable", undefined, "darwin")]).toEqual([true, true, false]);
	expect([spawnThreadOn("canary", "0", "darwin"), spawnThreadOn("stable", "1", "darwin"), spawnThreadOn("canary", "1", "win32")]).toEqual([false, true, false]);
});

describe.skipIf(process.platform === "win32")("a command started in a thread", () => {
	it.each([
		["held", "holds neither the main thread nor the next command while the kernel holds its start"],
		["lost", "is never started a second time when its thread dies"],
		["no-thread", "starts directly when no thread comes up"],
		["stop", "is stopped with its whole group, and keeps its caller's folder and environment"],
	])("%s: %s", async (scenario) => {
		const dir = mkdtempSync(join(root, `${scenario}-`));
		const { code, stderr } = await programs.run("bun", [resolve(__dirname, "fixtures/spawn-thread-driver.ts"), scenario, dir], {
			cwd: resolve(__dirname, "../../.."),
			env: { ...process.env, HOME: root, TMPDIR: root, DEV3_TEST_ROOT: root, DEV3_HOME: join(root, ".dev3.0"), DEV3_SPAWN_THREAD: "1" },
		});
		expect(code, stderr).toBe(0);
	}, 40_000);
});
