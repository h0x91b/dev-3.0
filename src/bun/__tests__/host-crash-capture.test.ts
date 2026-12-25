import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { reportPreviousHostCrashes } from "../host-crash-capture";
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


	it("never reports this host's own file", () => {
		const { dir, reportsDir } = setup();
		const own = `${hostLogBase(new Date(), process.pid)}.stderr.log`;
		writeFileSync(join(dir, own), "header\npanic(Worker): boom\n");
		expect(reportPreviousHostCrashes({ ...options(dir, reportsDir), platform: "linux", isAlive: undefined, nowMs: Date.now() })).toBe(0);
		expect(readdirSync(dir)).toEqual([own]);
	});
});
