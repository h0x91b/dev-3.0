/**
 * The pure rules of a pane run (seq 1538): what a command must survive before a
 * pane is opened, how a bounded tail is taken, what an outcome line says, and how
 * ONE command string becomes a process on each shell dialect.
 *
 * The Windows dialect is asserted here because it cannot be asserted from a macOS
 * run of the real thing — the dialect is the part a POSIX-shaped assumption breaks.
 */
import { describe, it, expect } from "vitest";
import { PANE_RUN_FAILED_AUTO_CLOSE_SECONDS, isPaneRunId, paneRunCommandProblem, paneRunDismissal } from "../../shared/pane-runs";
import { paneRunShell } from "../pane-run-store";

describe("run ids and labels", () => {
	it("accepts only the minted shape, so a run id can safely appear in a file name and an argv", () => {
		expect(isPaneRunId("run-0123456789ab")).toBe(true);
		expect(isPaneRunId("run-0123456789AB")).toBe(false);
		expect(isPaneRunId("run-0123456789")).toBe(false);
		expect(isPaneRunId("../run-0123456789ab")).toBe(false);
		expect(isPaneRunId(42)).toBe(false);
	});
});

describe("commands a pane must never be opened for", () => {
	it("refuses a newline, because the pane would run a second unreviewed command", () => {
		expect(paneRunCommandProblem("bun run build\nrm -rf .")).toMatch(/newline/);
		expect(paneRunCommandProblem("bun run build\r")).toMatch(/newline/);
		expect(paneRunCommandProblem("bun\0run")).toMatch(/NUL/);
	});
});

describe("what a finished pane does with itself", () => {
	it("bounds every outcome and treats an unreadable one as a failure, never as a success", () => {
		for (const exitCode of [0, 1, 137, null]) {
			expect(paneRunDismissal(exitCode).autoCloseMs, String(exitCode)).toBeGreaterThan(0);
		}
		// null is what a signal death writes: killed is not clean.
		expect(paneRunDismissal(null).autoCloseMs).toBe(PANE_RUN_FAILED_AUTO_CLOSE_SECONDS * 1000);
	});
});

describe("paneRunShell — the one place a shell dialect genuinely differs", () => {
	it("falls back to $? when nothing set $LASTEXITCODE, so a mistyped command cannot exit 0", () => {
		const script = paneRunShell("nosuchtool", { platform: "win32", env: { WINDIR: "C:\\Windows" } }).argv[3];
		// A cmdlet or a command that was never found leaves $LASTEXITCODE null, and a
		// bare `exit $LASTEXITCODE` would turn "never ran" into "exit code 0".
		expect(script).not.toMatch(/;\s*exit \$LASTEXITCODE\s*$/);
		expect(script).toContain("if ($null -eq $dev3Code) { if ($dev3Ok) { exit 0 } else { exit 1 } }");
		// $? is captured BEFORE anything else runs, or it would describe our own read.
		expect(script.indexOf("$dev3Ok = $?")).toBeLessThan(script.indexOf("$dev3Code = $LASTEXITCODE"));
	});
});
