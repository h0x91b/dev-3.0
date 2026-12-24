/**
 * The Windows build step, run by the shell that runs it on the runner. PowerShell reports only the
 * LAST command's exit code, so without the step's first line a failed earlier command stays green.
 * Skipped where `pwsh` is not installed; every CI leg of the packaged proof has it.
 */

import { spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { readWorkflow, stepScript } from "./helpers/workflow-yaml";

const hasPwsh = spawnSync("pwsh", ["-NoProfile", "-Command", "exit 0"]).status === 0;
const SCRIPT = stepScript(readWorkflow("release-build-windows.yml"), "Build release").replaceAll("${{ inputs.channel }}", "stable");
const COMMANDS = SCRIPT.trim().split("\n").filter((line) => /^bunx? /.test(line));
/** Windows spells it `Path`; a second `PATH` beside it could lose to the real one. */
const PATH_KEY = Object.keys(process.env).find((key) => key.toUpperCase() === "PATH") ?? "PATH";
const dirs: string[] = [];
afterEach(() => {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function runStep(failing: string | null) {
	const dir = mkdtempSync(join(tmpdir(), "dev3-pwsh-step-"));
	dirs.push(dir);
	const log = join(dir, "log");
	for (const name of ["bun", "bunx"]) {
		if (process.platform === "win32") {
			writeFileSync(join(dir, `${name}.cmd`), `@echo off\r\necho ${name} %*>>"%STEP_LOG%"\r\nif "${name} %*"=="%STEP_FAILS%" exit /b 1\r\nexit /b 0\r\n`);
		} else {
			writeFileSync(join(dir, name), `#!/bin/sh\necho "${name} $*" >> "$STEP_LOG"\n[ "${name} $*" != "$STEP_FAILS" ]\n`, { mode: 0o755 });
		}
	}
	// GitHub wraps a pwsh `run:` script exactly like this.
	const step = join(dir, "step.ps1");
	writeFileSync(step, `$ErrorActionPreference = 'stop'\n${SCRIPT}\nif ((Test-Path -LiteralPath variable:\\LASTEXITCODE)) { exit $LASTEXITCODE }\n`);
	const result = spawnSync("pwsh", ["-NoProfile", "-Command", `. '${step}'`], {
		cwd: dir,
		encoding: "utf8",
		env: { ...process.env, [PATH_KEY]: `${dir}${delimiter}${process.env[PATH_KEY]}`, STEP_LOG: log, STEP_FAILS: failing ?? "" },
	});
	return { status: result.status, ran: readFileSync(log, "utf8").trim().split(/\r?\n/), output: `${result.stdout}${result.stderr}` };
}

describe.skipIf(!hasPwsh)("the Windows build step under PowerShell", () => {
	it("goes green when every command succeeds", () => {
		const step = runStep(null);
		expect(step.status, step.output).toBe(0);
		expect(step.ran).toHaveLength(COMMANDS.length);
	}, 60_000);

	it.each(COMMANDS)("goes red and stops when `%s` fails", (command) => {
		const step = runStep(command);
		expect(step.status, step.output).not.toBe(0);
		expect(step.ran[step.ran.length - 1]).toBe(command);
	}, 60_000);
});
