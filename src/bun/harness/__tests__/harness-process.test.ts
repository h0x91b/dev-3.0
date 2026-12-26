import { mkdtempSync, readFileSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { afterAll, beforeAll, expect, it } from "vitest";
import { TestPrograms } from "./test-programs";

interface Report {
	shared: boolean;
	reasons: string[];
	restarted: boolean;
	spared: boolean;
	ends: boolean;
	stopped: string;
	bytes: number;
	mostUnread: number;
	wanted: number;
	orphan: number;
	orphanAlive: boolean;
}

const programs = new TestPrograms();
let dir = "";
let report: Report;

beforeAll(async () => {
	dir = realpathSync(mkdtempSync(join(tmpdir(), "dev3-harness-process-")));
	const { code, stderr } = await programs.run("bun", [resolve(__dirname, "fixtures/process-driver.ts"), dir], { cwd: resolve(__dirname, "../../../.."), env: { ...process.env, HOME: dir, TMPDIR: dir } });
	if (code !== 0) throw new Error(`exited ${code}: ${stderr}`);
	report = JSON.parse(readFileSync(join(dir, "result.json"), "utf8"));
}, 120_000);

afterAll(async () => {
	await programs.stop();
	if (dir) rmSync(dir, { recursive: true, force: true });
});

it("loses every worker of a process that crashed, keeps dev3, and starts the next worker in a new process", () => {
	expect(report.shared).toBe(true);
	expect(report.reasons).toHaveLength(2);
	for (const reason of report.reasons) expect(reason).toContain("the harness process ended");
	expect(report.restarted).toBe(true);
});

it("runs each next worker in a process of its own, so a second crash takes no other with it, and ends it with its worker", () => {
	expect(report.spared).toBe(true);
	expect(report.ends).toBe(true);
});

it("reaches a blocked worker with the host's stop", () => {
	expect(report.stopped).toBe("run");
});

it("hands over all of a command's output and holds the command back while the reader is behind", () => {
	expect(report.bytes).toBe(report.wanted);
	expect(report.mostUnread).toBeLessThan(32 * 1024 * 1024);
});

it("leaves no process behind when dev3 is killed, even with a worker that spins", () => {
	expect(report.orphan).toBeGreaterThan(0);
	expect(report.orphanAlive).toBe(false);
});
