import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, statSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { redirectHostStderr, reportPreviousHostCrashes } from "../host-crash-capture";
import { hostLogBase } from "../host-crash-report";

const { warn } = vi.hoisted(() => ({ warn: vi.fn() }));
vi.mock("../logger", () => ({
	createLogger: () => ({ debug: vi.fn(), info: vi.fn(), warn, error: vi.fn() }),
	getLogPath: () => "/nonexistent-log-dir",
}));

let root: string;
beforeEach(() => {
	root = mkdtempSync(join(tmpdir(), "host-crash-"));
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

describe("redirectHostStderr", () => {
	const base = { platform: "linux" as const, stderrIsDevNull: true, pid: 55, now: new Date("2026-12-09T08:05:03Z"), appBuild: "1.0.0+abc" };

	it("points fd 2 at a fresh private file and writes a header", async () => {
		const dir = join(root, "crash");
		const dup2 = vi.fn(() => 2);
		const path = await redirectHostStderr({ ...base, dir, dup2 });
		expect(path).toBe(join(dir, "host-20261209-080503-55.stderr.log"));
		expect(dup2).toHaveBeenCalledWith(expect.any(Number), 2);
		expect(readFileSync(path!, "utf8")).toContain("pid=55 app=1.0.0+abc");
		expect(statSync(path!).mode & 0o777).toBe(0o600);
	});

	it("skips a stderr that is not /dev/null and an unsupported platform", async () => {
		const dup2 = vi.fn(() => 2);
		expect(await redirectHostStderr({ ...base, dir: root, dup2, stderrIsDevNull: false })).toBeNull();
		expect(await redirectHostStderr({ ...base, dir: root, dup2, platform: "win32" })).toBeNull();
		expect(dup2).not.toHaveBeenCalled();
	});

	it("survives a failing dup2 and leaves no empty file behind", async () => {
		const dir = join(root, "crash");
		expect(await redirectHostStderr({ ...base, dir, dup2: () => -1 })).toBeNull();
		expect(readdirSync(dir)).toEqual([]);
	});
});

describe("reportPreviousHostCrashes", () => {
	const bun = { version: "1.3.14", revision: "0d9b296", platform: "darwin", arch: "arm64" };
	const createdAt = new Date("2026-12-08T10:00:00Z");

	function setup() {
		const dir = join(root, "crash");
		const reportsDir = join(root, "reports");
		mkdirSync(dir);
		mkdirSync(reportsDir);
		return { dir, reportsDir };
	}

	const ips = (pid: number) =>
		`{"app_name":"bun"}\n${JSON.stringify({
			pid, captureTime: "2026-12-08 11:00:00", exception: { type: "EXC_BREAKPOINT", signal: "SIGTRAP" }, faultingThread: 0,
			threads: [{ name: "Worker", frames: [{ imageOffset: 100, imageIndex: 0 }] }], usedImages: [{ name: "bun", uuid: "U" }],
		})}`;

	const options = (dir: string, reportsDir: string) => ({
		dir, reportsDir, platform: "darwin" as const, isAlive: () => false, bun, nowMs: createdAt.getTime() + 3600_000,
	});

	it("reports a crash matched by pid and writes a sidecar", () => {
		const { dir, reportsDir } = setup();
		writeFileSync(join(dir, "host-20261208-100000-200.stderr.log"), "header\n");
		writeFileSync(join(reportsDir, "bun-2026-12-08-110000.ips"), ips(200));
		writeFileSync(join(reportsDir, "bun-2026-12-08-110001.ips"), ips(999));
		writeFileSync(join(reportsDir, "other-2026-12-08.ips"), ips(200));
		for (const f of readdirSync(reportsDir)) utimesSync(join(reportsDir, f), createdAt.getTime() / 1000 + 3000, createdAt.getTime() / 1000 + 3000);

		expect(reportPreviousHostCrashes(options(dir, reportsDir))).toBe(1);
		const sidecar = JSON.parse(readFileSync(join(dir, "host-20261208-100000-200.crash.json"), "utf8"));
		expect(sidecar).toMatchObject({ pid: 200, signal: "SIGTRAP", faultingThreadName: "Worker", frames: ["bun+0x64"] });
		expect(sidecar.bunReportUrl).toMatch(/^https:\/\/bun\.report\/1\.3\.14\/M_10d9b296/);
		expect(reportPreviousHostCrashes(options(dir, reportsDir))).toBe(0);
	});

	it("builds the link from the Bun named in the crashed run's header, not the running one", () => {
		const { dir, reportsDir } = setup();
		writeFileSync(join(dir, "host-20261208-100000-210.stderr.log"), "2026-12-08T10:00:00.000Z pid=210 app=x bun=1.3.10 revision=1234567890\n");
		writeFileSync(join(reportsDir, "bun-2026-12-08-110000.ips"), ips(210));
		utimesSync(join(reportsDir, "bun-2026-12-08-110000.ips"), createdAt.getTime() / 1000 + 3000, createdAt.getTime() / 1000 + 3000);
		expect(reportPreviousHostCrashes(options(dir, reportsDir))).toBe(1);
		const sidecar = JSON.parse(readFileSync(join(dir, "host-20261208-100000-210.crash.json"), "utf8"));
		expect(sidecar.bunReportUrl).toMatch(/^https:\/\/bun\.report\/1\.3\.10\/M_11234567/);
	});

	it("passes the run's creation time to the liveness check", () => {
		const { dir, reportsDir } = setup();
		writeFileSync(join(dir, "host-20261208-100000-220.stderr.log"), "header\npanic(Worker): boom\n");
		const isAlive = vi.fn(() => false);
		expect(reportPreviousHostCrashes({ ...options(dir, reportsDir), isAlive })).toBe(1);
		expect(isAlive).toHaveBeenCalledWith(220, createdAt.getTime());
	});

	it("reports a panic seen only in stderr", () => {
		const { dir, reportsDir } = setup();
		writeFileSync(join(dir, "host-20261208-100000-300.stderr.log"), "header\npanic(Worker): boom\n");
		expect(reportPreviousHostCrashes({ ...options(dir, reportsDir), platform: "linux" })).toBe(1);
	});

	const touch = (path: string, ms: number) => utimesSync(path, ms / 1000, ms / 1000);
	const nowMs = createdAt.getTime() + 3600_000;

	it("leaves a recent run without a report unmarked so a late .ips can still match", () => {
		const { dir, reportsDir } = setup();
		const log = join(dir, "host-20261208-100000-600.stderr.log");
		writeFileSync(log, "header\n");
		touch(log, nowMs - 60_000);
		expect(reportPreviousHostCrashes(options(dir, reportsDir))).toBe(0);
		expect(readdirSync(dir)).toEqual(["host-20261208-100000-600.stderr.log"]);
	});

	it("marks a recent clean run at once on Linux, where no .ips can arrive", () => {
		const { dir, reportsDir } = setup();
		const log = join(dir, "host-20261208-100000-650.stderr.log");
		writeFileSync(log, "header\n");
		touch(log, nowMs - 60_000);
		expect(reportPreviousHostCrashes({ ...options(dir, reportsDir), platform: "linux" })).toBe(0);
		expect(JSON.parse(readFileSync(join(dir, "host-20261208-100000-650.crash.json"), "utf8"))).toEqual({ crash: null });
	});

	it("marks the same run clean once it is old", () => {
		const { dir, reportsDir } = setup();
		const log = join(dir, "host-20261208-100000-600.stderr.log");
		writeFileSync(log, "header\n");
		touch(log, nowMs - 11 * 60_000);
		expect(reportPreviousHostCrashes(options(dir, reportsDir))).toBe(0);
		expect(JSON.parse(readFileSync(join(dir, "host-20261208-100000-600.crash.json"), "utf8"))).toEqual({ crash: null });
	});

	it("reports a recent run when its .ips has appeared", () => {
		const { dir, reportsDir } = setup();
		const log = join(dir, "host-20261208-100000-700.stderr.log");
		const report = join(reportsDir, "bun-2026-12-08-110000.ips");
		writeFileSync(log, "header\n");
		writeFileSync(report, ips(700));
		touch(log, nowMs - 60_000);
		touch(report, nowMs - 30_000);
		expect(reportPreviousHostCrashes(options(dir, reportsDir))).toBe(1);
		expect(readdirSync(dir)).toContain("host-20261208-100000-700.crash.json");
	});

	it("does not take its own logger echo of a crash summary for a new crash", () => {
		const { dir, reportsDir } = setup();
		const summary = JSON.stringify({ stderrTail: "panic(main thread): boom\nhttps://bun.report/1.3.14/M_1" });
		const echo = `\x1b[2m12:00:00.000\x1b[0m \x1b[31mERROR\x1b[0m \x1b[2m[host-crash]\x1b[0m Previous dev3 run crashed \x1b[2m${summary}\x1b[0m`;
		const log = join(dir, "host-20261208-100000-800.stderr.log");
		writeFileSync(log, `header\n${echo}\n`);
		touch(log, nowMs - 11 * 60_000);
		expect(reportPreviousHostCrashes(options(dir, reportsDir))).toBe(0);
	});

	it("warns when DiagnosticReports cannot be read, but not when it is missing", () => {
		const { dir } = setup();
		const log = join(dir, "host-20261208-100000-900.stderr.log");
		writeFileSync(log, "header\n");
		touch(log, nowMs - 11 * 60_000);
		const notADir = join(root, "file");
		writeFileSync(notADir, "x");
		warn.mockClear();
		reportPreviousHostCrashes(options(dir, join(root, "missing")));
		expect(warn).not.toHaveBeenCalled();
		rmSync(join(dir, "host-20261208-100000-900.crash.json"));
		reportPreviousHostCrashes(options(dir, notADir));
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("never reports this host's own file", () => {
		const { dir, reportsDir } = setup();
		const own = `${hostLogBase(new Date(), process.pid)}.stderr.log`;
		writeFileSync(join(dir, own), "header\npanic(Worker): boom\n");
		expect(reportPreviousHostCrashes({ ...options(dir, reportsDir), platform: "linux", isAlive: undefined, nowMs: Date.now() })).toBe(0);
		expect(readdirSync(dir)).toEqual([own]);
	});

	it("marks a clean run, and leaves a live run alone", () => {
		const { dir, reportsDir } = setup();
		for (const pid of [400, 500]) {
			const file = join(dir, `host-20261208-100000-${pid}.stderr.log`);
			writeFileSync(file, "header\n");
			touch(file, nowMs - 11 * 60_000);
		}
		const isAlive = (pid: number) => pid === 500;
		expect(reportPreviousHostCrashes({ ...options(dir, reportsDir), isAlive })).toBe(0);
		expect(JSON.parse(readFileSync(join(dir, "host-20261208-100000-400.crash.json"), "utf8"))).toEqual({ crash: null });
		expect(readdirSync(dir).filter((f) => f.endsWith(".crash.json"))).toEqual(["host-20261208-100000-400.crash.json"]);
	});
});
