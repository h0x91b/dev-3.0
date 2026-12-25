/**
 * The launch dialect itself: which dialect a platform selects, what the Windows
 * PowerShell flavour renders, and where the POSIX-only tmux guard fires.
 *
 * The POSIX rendering is pinned separately in
 * `platform-launch-posix-golden.test.ts` — that file is the regression net; this
 * one covers the Windows half, which no POSIX CI machine can execute.
 */
import { describe, it, expect, beforeAll, afterAll } from "vitest";
import { launchDialect, powerShellQuote } from "../../shared/platform-launch";
import { ENV_UNSET } from "../../shared/agent-accounts";

const PS = "C:\\Windows\\System32\\WindowsPowerShell\\v1.0\\powershell.exe";

describe("Windows PowerShell dialect", () => {
	const d = launchDialect("win32");
	const originalSystemRoot = process.env.SystemRoot;

	// windowsPowerShellPath() reads the live env for the no-explicit-path cases.
	beforeAll(() => {
		process.env.SystemRoot = "C:\\Windows";
	});
	afterAll(() => {
		if (originalSystemRoot === undefined) delete process.env.SystemRoot;
		else process.env.SystemRoot = originalSystemRoot;
	});

	it("quotes by doubling single quotes, never by backslash, and sets and removes environment variables", () => {
		expect(powerShellQuote("it's")).toBe("'it''s'");
		expect(d.quote("C:\\tmp\\a b")).toBe("'C:\\tmp\\a b'");
		expect(d.envLines({ FOO: "bar baz", GONE: ENV_UNSET })).toEqual([
			"$env:FOO = 'bar baz'",
			'Remove-Item "Env:\\GONE" -ErrorAction SilentlyContinue',
		]);
	});

	it("runs a wrapper script through -File, never through a shell string, and emulates exec by exiting with the child's code", () => {
		expect(d.runScript("C:\\tmp\\run.ps1", { shellPath: PS })).toBe(
			`& '${PS}' -NoLogo -NoProfile -ExecutionPolicy Bypass -File 'C:\\tmp\\run.ps1'`,
		);
		// exec is emulated by exiting with the child's code.
		expect(d.execReplacing(d.interactiveShellCommand(PS))).toBe(
			`& '${PS}' -NoLogo -NoProfile -NoExit; exit $LASTEXITCODE`,
		);
	});

	it("uses no POSIX shell constructs anywhere in a rendered script", () => {
		const script = [
			...d.header(),
			...d.envLines({ FOO: "bar" }),
			...d.saveTerminalState(),
			...d.announceAndRun("Starting: claude", "claude"),
			d.captureExitCode("__EC"),
			...d.restoreTerminalState(),
			...d.branchOnFailure("__EC", { fail: [d.print(d.style("✗ %s", "error"), { args: [d.exitCodeArg("__EC")] })] }),
			...d.loopForever([d.readLine()]),
			...d.declareFunction("check_and_run", ["  Write-Host 'x'"]),
		].join("\n");
		expect(script).not.toContain("#!/bin/bash");
		expect(script).not.toContain("export ");
		expect(script).not.toMatch(/\bprintf\b/);
		expect(script).not.toMatch(/\bexec\b/);
		expect(script).not.toMatch(/\bread -/);
		expect(script).not.toContain("&>/dev/null");
		expect(script).not.toContain("\\033");
	});
});

describe("POSIX launch spec", () => {
	it("runs the wrapper script through the login shell", () => {
		expect(launchDialect("darwin").scriptLaunch("/tmp/run.sh", { cwd: "/w/t", env: {}, shellPath: "/bin/zsh" })).toEqual({
			executable: "/bin/zsh",
			argv: ["/tmp/run.sh"],
			cwd: "/w/t",
			env: {},
		});
	});
});

