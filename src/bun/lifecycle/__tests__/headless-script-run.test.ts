import { mkdtempSync, readFileSync, existsSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// Real processes: the point is what the user's shell really does with the script, its env and its streams. Vitest runs
// under Node with Bun.spawn stubbed, so the wrapper is backed by child_process, the same fds handed straight through.
vi.mock("../../spawn", async () => {
	const { spawn: nodeSpawn } = await import("node:child_process");
	return {
		spawn: (cmd: string[], opts: { cwd: string; env: Record<string, string>; stdin?: string; stdout: number; stderr: number }) => {
			// An open pipe nobody writes to is what a forgotten stdin would be: a `read` would wait on it forever.
			const stdin = opts.stdin === "ignore" ? "ignore" : "pipe";
			const child = nodeSpawn(cmd[0], cmd.slice(1), { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: [stdin, opts.stdout, opts.stderr] });
			const proc = {
				signalCode: null as string | null,
				kill: (signal: number) => child.kill(signal),
				exited: new Promise<number | null>((resolve) => child.on("exit", (code, signal) => {
					proc.signalCode = signal;
					resolve(code);
				})),
			};
			return proc;
		},
	};
});

import { runHeadlessScript } from "../headless-script-run";
function files() {
	const dir = mkdtempSync(join(tmpdir(), "headless-script-"));
	return { wrapper: join(dir, "wrapper"), body: join(dir, "body.sh"), status: join(dir, "status"), log: join(dir, "log") };
}

describe.skipIf(process.platform === "win32")("runHeadlessScript", () => {
	it("runs the script in its folder with the task env, and leaves only the log", async () => {
		const run = files();
		const cwd = mkdtempSync(join(tmpdir(), "headless-cwd-"));
		const outcome = await runHeadlessScript({ files: run, script: 'echo "env=$DEV3_TEST_VALUE"; pwd', cwd, env: { DEV3_TEST_VALUE: "from-task" }, timeoutMs: 30_000 });
		expect(outcome).toEqual({ kind: "ok" });
		const log = readFileSync(run.log, "utf8");
		expect(log).toContain("env=from-task");
		expect(log).toContain(cwd.split("/").pop());
		expect(existsSync(run.body)).toBe(false);
	});

	it("reports a failing script's exit code, with stdout and stderr both in the log", async () => {
		const run = files();
		const outcome = await runHeadlessScript({ files: run, script: "echo to-out; echo to-err 1>&2; exit 3", cwd: tmpdir(), env: {}, timeoutMs: 30_000 });
		expect(outcome).toEqual({ kind: "failed", exitCode: 3 });
		const log = readFileSync(run.log, "utf8");
		expect(log).toContain("to-out");
		expect(log).toContain("to-err");
	});

	it("kills a script that outlives its time limit", async () => {
		const run = files();
		const started = Date.now();
		const outcome = await runHeadlessScript({ files: run, script: "sleep 30", cwd: tmpdir(), env: {}, timeoutMs: 300 });
		expect(outcome).toEqual({ kind: "unfinished", reason: "timed-out" });
		expect(Date.now() - started).toBeLessThan(15_000);
	});

	it("never waits on stdin", async () => {
		const run = files();
		const outcome = await runHeadlessScript({ files: run, script: "read line; echo \"got=$line\"", cwd: tmpdir(), env: {}, timeoutMs: 5_000 });
		expect(outcome.kind).not.toBe("unfinished");
	});
});
