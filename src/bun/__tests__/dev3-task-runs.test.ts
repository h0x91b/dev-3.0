import { chmodSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, beforeEach, describe, expect, it, vi } from "vitest";

// Real processes: what is under test is the process group, the pipe into the log and the exit code. Vitest runs under
// Node with Bun.spawn stubbed, so the wrapper is backed by child_process.
vi.mock("../spawn", async () => {
	const { spawn: nodeSpawn } = await import("node:child_process");
	return {
		spawn: (cmd: string[], opts: { cwd: string; env: Record<string, string>; detached?: boolean }) => {
			const child = nodeSpawn(cmd[0], cmd.slice(1), { cwd: opts.cwd, env: { ...process.env, ...opts.env }, stdio: "ignore", detached: opts.detached });
			return { pid: child.pid, exited: new Promise<number | null>((resolve) => child.on("exit", (code) => resolve(code))) };
		},
	};
});

const pidCwd = vi.hoisted(() => ({ value: null as string | null }));
vi.mock("../process-reaper", async (importOriginal) => ({
	...(await importOriginal<typeof import("../process-reaper")>()),
	getPidCwd: async () => pidCwd.value,
}));

import { listDev3Runs, resetDev3RunsForTests, startDev3Run, stopDev3Run } from "../dev3-task-runs";

// The log sink is dev3's own CLI verb; a two-line stand-in appends what it is given.
const sinkDir = mkdtempSync(join(tmpdir(), "dev3-runs-sink-"));
const sink = join(sinkDir, "dev3");
writeFileSync(sink, '#!/bin/sh\ncat >> "$2"\n');
chmodSync(sink, 0o755);
const previousCli = process.env.DEV3_PANE_RUN_CLI;
process.env.DEV3_PANE_RUN_CLI = sink;
afterAll(() => {
	if (previousCli === undefined) delete process.env.DEV3_PANE_RUN_CLI;
	else process.env.DEV3_PANE_RUN_CLI = previousCli;
});

function alive(pid: number): boolean {
	try {
		process.kill(pid, 0);
		return true;
	} catch {
		return false;
	}
}

async function until(check: () => Promise<boolean> | boolean, timeoutMs = 10_000): Promise<void> {
	const deadline = Date.now() + timeoutMs;
	while (!(await check())) {
		if (Date.now() > deadline) throw new Error("timed out");
		await new Promise((resolve) => setTimeout(resolve, 50));
	}
}

function read(path: string): string {
	try {
		return readFileSync(path, "utf8");
	} catch {
		return "";
	}
}

function task() {
	const taskRoot = mkdtempSync(join(tmpdir(), "dev3-runs-task-"));
	const cwd = mkdtempSync(join(tmpdir(), "dev3-runs-cwd-"));
	return { taskRoot, cwd, logPath: join(taskRoot, "logs", "script.log") };
}

beforeEach(() => {
	resetDev3RunsForTests();
	pidCwd.value = null;
});

describe.skipIf(process.platform === "win32")("dev3 task runs", () => {
	it("stops the whole process group, not only the shell", async () => {
		const t = task();
		const marker = join(t.cwd, "child.pid");
		await startDev3Run({ ...t, kind: "dev-server", name: "dev", command: `sleep 30 & echo $! > ${marker}; wait`, env: {} });
		await until(() => read(marker).trim().length > 0);
		const childPid = Number(read(marker).trim());
		expect(alive(childPid)).toBe(true);
		expect(await stopDev3Run(t.taskRoot, "dev-server", "dev")).toBe(true);
		await until(() => !alive(childPid));
		const [run] = await listDev3Runs(t.taskRoot, "dev-server");
		expect(run).toMatchObject({ running: false, stopped: true, exitCode: null });
		expect(await stopDev3Run(t.taskRoot, "dev-server", "dev")).toBe(false);
	});

	it("finds a run of an earlier app by its pid, unless that pid now works somewhere else", async () => {
		const t = task();
		await startDev3Run({ ...t, kind: "dev-server", name: "dev", command: "sleep 30", env: {} });
		resetDev3RunsForTests();
		pidCwd.value = t.cwd;
		expect((await listDev3Runs(t.taskRoot))[0].running).toBe(true);
		resetDev3RunsForTests();
		pidCwd.value = "/somewhere/else";
		expect((await listDev3Runs(t.taskRoot))[0].running).toBe(false);
		resetDev3RunsForTests();
		pidCwd.value = t.cwd;
		await stopDev3Run(t.taskRoot, "dev-server", "dev");
	});

	it("never leaves an unstoppable group when two starts of one run race", { timeout: 15000 }, async () => {
		const t = task();
		const pids = join(t.cwd, "pids");
		const start = () => startDev3Run({ ...t, kind: "dev-server", name: "dev", command: `echo $$ >> ${pids}; exec sleep 30`, env: {} });
		await Promise.all([start(), start()]);
		await until(() => read(pids).trim() !== "");
		await new Promise((resolve) => setTimeout(resolve, 300));
		const started = read(pids).trim().split("\n").map(Number);
		expect(await stopDev3Run(t.taskRoot, "dev-server", "dev")).toBe(true);
		await until(() => started.every((pid) => !alive(pid)), 6000);
	});
});

