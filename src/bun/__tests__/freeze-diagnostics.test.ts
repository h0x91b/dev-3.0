import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyFreezeDiagnosticsSetting, configureFreezeDiagnostics, freezeDiagnosticsRunning, recordFreezeDiagnostic, stopFreezeDiagnostics, writePtyOutput } from "../freeze-diagnostics";
import { type PtyOutputRequest } from "../freeze-diagnostics/protocol";
import { ptyOutputRecorder } from "../freeze-diagnostics/pty-output";

const logRoot = vi.hoisted(() => ({ path: "/unused" }));
vi.mock("../logger", () => ({ createLogger: () => ({ info: vi.fn(), warn: vi.fn() }), getLogPath: () => logRoot.path }));
const directories: string[] = [];
afterEach(() => { for (const dir of directories.splice(0)) rmSync(dir, { recursive: true, force: true }); });

describe("opt-in local freeze diagnostics", () => {
	it("starts and stops the collector with the saved setting, on every platform the same way", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-freeze-toggle-"));
		directories.push(dir);
		const workerPath = join(dir, "worker.mjs");
		// A worker that only stays alive: this proves the lifecycle, not the sampler.
		writeFileSync(workerPath, "import { parentPort } from 'node:worker_threads';\nparentPort?.on('message', () => {});\n");

		// Nothing is configured yet, so an enabled setting cannot start anything.
		applyFreezeDiagnosticsSetting(true, "darwin");
		expect(freezeDiagnosticsRunning()).toBe(false);

		configureFreezeDiagnostics({ workerPath, version: "test", build: "test" });
		try {
			// An unsupported host ignores the setting instead of half-starting.
			applyFreezeDiagnosticsSetting(true, "linux");
			expect(freezeDiagnosticsRunning()).toBe(false);
			applyFreezeDiagnosticsSetting(true, "win32");
			expect(freezeDiagnosticsRunning()).toBe(false);

			applyFreezeDiagnosticsSetting(true, "darwin");
			expect(freezeDiagnosticsRunning()).toBe(true);
			// Saving the settings again must not stack a second collector.
			applyFreezeDiagnosticsSetting(true, "darwin");
			expect(freezeDiagnosticsRunning()).toBe(true);

			applyFreezeDiagnosticsSetting(false, "darwin");
			expect(freezeDiagnosticsRunning()).toBe(false);
			// Turning it off stops future collection: a beat now reaches nobody.
			expect(() => recordFreezeDiagnostic({ kind: "host" })).not.toThrow();

			// And it can come back on in the same session, without a restart.
			applyFreezeDiagnosticsSetting(true, "darwin");
			expect(freezeDiagnosticsRunning()).toBe(true);
		} finally {
			stopFreezeDiagnostics();
		}
		expect(freezeDiagnosticsRunning()).toBe(false);
	});
});

describe("recent terminal output for a stuck renderer", () => {
	const request: PtyOutputRequest = { event: "capture-pty-output", session: "freeze-1-10", number: 2, reasons: ["window-1-heartbeat-missing"] };
	afterEach(() => {
		stopFreezeDiagnostics();
		ptyOutputRecorder.setEnabled(false);
		logRoot.path = "/unused";
	});

	it("refuses a dump name that is not one of the collector's own files", () => {
		const dir = mkdtempSync(join(tmpdir(), "dev3-freeze-pty-name-"));
		directories.push(dir);
		ptyOutputRecorder.setEnabled(true);
		ptyOutputRecorder.record({}, "task", "x");
		expect(writePtyOutput({ ...request, session: "../escape" }, { directory: dir }).ok).toBe(false);
		expect(readdirSync(dir)).toEqual([]);
	});
});
