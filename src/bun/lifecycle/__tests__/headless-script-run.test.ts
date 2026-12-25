import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// Real processes: the point is what the user's shell really does with the script, its env and its streams. Vitest runs
// under Node with Bun.spawn stubbed, so the wrapper is backed by child_process, the same fds handed straight through.
vi.mock("../../spawn", async () => {
	const { spawn: nodeSpawn } = await import("node:child_process");
	return {
		spawn: (cmd: string[], opts: { cwd: string; env: Record<string, string>; stdin?: string; stdout: number; stderr: number; detached?: boolean }) => {
			// An open pipe nobody writes to is what a forgotten stdin would be: a `read` would wait on it forever.
			const stdin = opts.stdin === "ignore" ? "ignore" : "pipe";
			const child = nodeSpawn(cmd[0], cmd.slice(1), { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: [stdin, opts.stdout, opts.stderr], detached: opts.detached });
			const proc = {
				pid: child.pid,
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
	// `logs/` does not exist yet, as in a task folder whose worktree came from elsewhere.
	return { body: join(dir, "body.sh"), log: join(dir, "logs", "setup.log") };
}

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

describe.skipIf(process.platform === "win32")("runHeadlessScript", () => {
	it("runs the script in its folder with the task env, and removes the script it wrote", async () => {
		const run = files();
		const cwd = mkdtempSync(join(tmpdir(), "headless-cwd-"));
		const outcome = await runHeadlessScript({ files: run, script: 'echo "env=$DEV3_TEST_VALUE"; pwd', cwd, env: { DEV3_TEST_VALUE: "from-task" }, timeoutMs: 30_000 });
		expect(outcome).toEqual({ kind: "ok" });
		const log = readFileSync(run.log, "utf8");
		expect(log).toContain("env=from-task");
		expect(log).toContain(cwd.split("/").pop());
		expect(existsSync(run.body)).toBe(false);
	});

	it("kills what the script started too, not only its shell", async () => {
		const run = files();
		const pidFile = join(mkdtempSync(join(tmpdir(), "headless-pid-")), "child");
		const outcome = await runHeadlessScript({ files: run, script: `sleep 47 & echo $! > ${pidFile}; wait`, cwd: tmpdir(), env: {}, timeoutMs: 500 });
		expect(outcome).toEqual({ kind: "unfinished", reason: "timed-out" });
		const child = Number(readFileSync(pidFile, "utf8").trim());
		await vi.waitFor(() => expect(alive(child)).toBe(false), { timeout: 5_000 });
	});
});
