/**
 * A project script run with no terminal: for dev3 tasks, which have no pane to run it in and must never start a tmux
 * server (own-harness D5). Same outcome and log tail as the cleanup script's tmux run, so its failures surface the
 * same way. See decisions/2026/12/12/dev3-harness-scripts-and-turn-context.md.
 */
import { chmodSync, closeSync, mkdirSync, openSync, unlinkSync } from "node:fs";
import { dirname } from "node:path";
import { launchDialect } from "../../shared/platform-launch";
import { markCurrentPreparationTree } from "../preparation-runtime";
import { killProcessTree, ownProcessGroup } from "../process-reaper";
import { writeLaunchScript } from "../rpc-handlers/shared-pure";
import { getUserShell } from "../shell-env";
import { spawn } from "../spawn";
import { dev3TaskTempPath } from "../temp-paths";
import type { CleanupOutcome } from "./cleanup-script-run";

/** The script dev3 writes, and where its output goes. The log stays after the run: it is the user's only view of it. */
export interface HeadlessScriptFiles {
	body: string;
	log: string;
}

export type HeadlessScriptKind = "setup" | "cleanup";

/** `taskRoot` is the task's own folder (`git.taskDir`), which outlives the worktree; its `logs/` holds the dev server's too. */
export function headlessScriptFiles(taskId: string, taskRoot: string, kind: HeadlessScriptKind): HeadlessScriptFiles {
	return {
		body: dev3TaskTempPath(taskId, `${kind}-headless${launchDialect().scriptExtension}`),
		log: headlessScriptLogPath(taskRoot, kind),
	};
}

export function headlessScriptLogPath(taskRoot: string, kind: HeadlessScriptKind): string {
	return `${taskRoot}/logs/${kind}.log`;
}

export interface HeadlessScriptRun {
	files: HeadlessScriptFiles;
	script: string;
	cwd: string;
	env: Record<string, string>;
	timeoutMs: number;
}

/**
 * Runs `script` in the user's shell with stdin closed and both streams in `files.log`, started afresh. The shell leads
 * its own process group, so a timeout or a cancelled preparation kills what the script started, not only the shell.
 */
export async function runHeadlessScript(run: HeadlessScriptRun): Promise<CleanupOutcome> {
	const dialect = launchDialect();
	let fd: number | null = null;
	try {
		mkdirSync(dirname(run.files.log), { recursive: true });
		// Owner-only and empty before the script writes: its output may hold what its env held.
		fd = openSync(run.files.log, "w", 0o600);
		chmodSync(run.files.log, 0o600);
		await writeLaunchScript(run.files.body, `${[...dialect.header(), run.script].join("\n")}\n`, { private: true });
		const spec = dialect.scriptLaunch(run.files.body, { shellPath: getUserShell(), cwd: run.cwd, env: run.env });
		// One descriptor for both streams: two would each write from offset 0 over the other.
		const proc = spawn([spec.executable, ...spec.argv], { cwd: run.cwd, env: run.env, stdin: "ignore", stdout: fd, stderr: fd, ...ownProcessGroup() });
		markCurrentPreparationTree(proc.pid);
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<"timed-out">((resolve) => (timer = setTimeout(() => resolve("timed-out"), run.timeoutMs)));
		const settled = await Promise.race([proc.exited, timedOut]);
		clearTimeout(timer);
		if (settled === "timed-out") {
			await killProcessTree(proc.pid);
			await proc.exited.catch(() => {});
			return { kind: "unfinished", reason: "timed-out" };
		}
		if (settled === 0) return { kind: "ok" };
		return typeof settled === "number" && proc.signalCode === null
			? { kind: "failed", exitCode: settled }
			: { kind: "unfinished", reason: "no-status", detail: proc.signalCode ? `killed by ${proc.signalCode}` : undefined };
	} catch (error) {
		return { kind: "unfinished", reason: "could-not-start", detail: error instanceof Error ? error.message : String(error) };
	} finally {
		if (fd !== null) closeSync(fd);
		try {
			unlinkSync(run.files.body);
		} catch {
			// Never written.
		}
	}
}
