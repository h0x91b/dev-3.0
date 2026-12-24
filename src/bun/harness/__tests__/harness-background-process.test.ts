/**
 * Background commands for real: the thread, the shell and the processes. The rest is scripted in
 * `in-memory/background-commands.test.ts`. decisions/2026/12/24/background-bash-commands.md
 */
import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { TestPrograms } from "./test-programs";

const DRIVER = resolve(__dirname, "fixtures/background-command-driver.ts");
const programs = new TestPrograms();
let dir = "";
let out: Record<string, any>;

const alive = (file: string) => {
	try {
		process.kill(Number(readFileSync(join(dir, file), "utf8")), 0);
		return true;
	} catch {
		return false;
	}
};

describe.runIf(process.platform !== "win32")("a background command", () => {
	beforeAll(async () => {
		dir = mkdtempSync(join(tmpdir(), "background-command-"));
		const { code, stderr } = await programs.run("bun", [DRIVER, dir, "run"], { env: { ...process.env, HOME: dir, TMPDIR: dir } });
		if (code !== 0) throw new Error(stderr);
		out = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
	}, 60_000);
	afterAll(async () => {
		await programs.stop();
		if (dir) rmSync(dir, { recursive: true, force: true });
	});

	it("reports its exit code and both streams, and sees only the environment it was given", () => {
		const text = "out\nerr\nhome= only=this\n";
		expect(out.exit).toEqual({ cause: "exited", code: 3, text, log: text });
	});

	it("is stopped with what it started, by force when it will not go", () => {
		expect(out.stop).toEqual({ sofar: "up\n", cause: "stopped", code: null, alive: false, after: null });
		expect(out.late).toEqual({ cause: "timed-out", forced: true });
	});

	it("keeps a flood within its tail and its log", () => {
		expect(out.flood).toMatchObject({ cause: "stopped", over: true, dropped: true });
		expect(out.flood.tail).toBeLessThanOrEqual(64 * 1024);
		expect(out.flood.logSize).toBeLessThanOrEqual(8 * 1024 * 1024 + 256 * 1024);
	});

	it("does not start in a folder that is gone", () => {
		expect(out.nowhere).toMatch(/^Working directory does not exist/);
	});

	it("dies with dev3, however dev3 dies", async () => {
		const host = spawn("bun", [DRIVER, dir, "die"], { env: { ...process.env, HOME: dir, TMPDIR: dir }, stdio: "ignore" });
		await expect.poll(() => existsSync(join(dir, "ready")), { timeout: 20_000 }).toBe(true);
		expect(alive("dies.child")).toBe(true);
		host.kill("SIGKILL");
		await expect.poll(() => alive("dies.child") || alive("dies.pid"), { timeout: 10_000 }).toBe(false);
	}, 40_000);
});
