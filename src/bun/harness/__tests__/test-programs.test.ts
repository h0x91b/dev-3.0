import { spawn } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { TestPrograms } from "./test-programs";

const STUCK = resolve(__dirname, "fixtures/stuck-program.ts");

const alive = (pid: number) => {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
};

describe.skipIf(process.platform === "win32")("a test program that never ends", () => {
	let dir: string;
	let pids: number[];
	const started = async () => {
		const file = join(dir, "pids");
		await vi.waitFor(() => expect(existsSync(file) && readFileSync(file, "utf8")).toMatch(/^\d+ \d+$/), { timeout: 20_000 });
		pids = readFileSync(file, "utf8").split(" ").map(Number);
		expect(pids.map(alive)).toEqual([true, true]);
	};
	const allGone = () => vi.waitFor(() => expect(pids.filter(alive)).toEqual([]), { timeout: 20_000 });

	beforeEach(() => {
		dir = mkdtempSync(join(tmpdir(), "dev3-stuck-"));
		pids = [];
	});
	afterEach(() => {
		for (const pid of pids.filter(alive)) process.kill(pid, "SIGKILL");
		rmSync(dir, { recursive: true, force: true });
	});

	it("is stopped with the command it started, and no other one starts after that", async () => {
		const programs = new TestPrograms();
		const run = programs.run("bun", [STUCK, join(dir, "pids")]);
		await started();
		await programs.stop();
		expect((await run).code).toBeNull();
		await allGone();
		await expect(programs.run("bun", ["--version"])).rejects.toThrow("stopped");
	}, 60_000);

	it("ends with that command when the run that started it is killed", async () => {
		const runner = spawn("bun", ["-e", `require("node:child_process").spawn("bun", ${JSON.stringify([STUCK, join(dir, "pids")])}, { stdio: "ignore" }); setInterval(() => {}, 1000)`], { stdio: "ignore" });
		await started();
		runner.kill("SIGKILL");
		await allGone();
	}, 60_000);
});
