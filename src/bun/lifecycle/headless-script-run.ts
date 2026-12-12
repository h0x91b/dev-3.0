/**
 * A project script run with no terminal: for dev3 tasks, which have no pane to run it in and must never start a tmux
 * server (own-harness D5). Same files, outcome and log tail as the cleanup script's tmux run, so its failures surface
 * the same way. See decisions/2026/12/12/dev3-harness-scripts-and-turn-context.md.
 */
import { closeSync, openSync } from "node:fs";
import { launchDialect } from "../../shared/platform-launch";
import { writeLaunchScript } from "../rpc-handlers/shared-pure";
import { getUserShell } from "../shell-env";
import { spawn } from "../spawn";
import { dev3TaskTempPath } from "../temp-paths";
import { createPrivateRunOutputFiles, removeCleanupRunFiles, type CleanupOutcome, type CleanupScriptFiles } from "./cleanup-script-run";

/** Where a dev3 task's setup script and its output live while it runs; the wrapper and status are unused. */
export function headlessSetupFiles(taskId: string): CleanupScriptFiles {
	const ext = launchDialect().scriptExtension;
	return {
		wrapper: dev3TaskTempPath(taskId, `setup-headless-unused${ext}`),
		body: dev3TaskTempPath(taskId, `setup-headless${ext}`),
		status: dev3TaskTempPath(taskId, "setup-headless-status"),
		log: dev3TaskTempPath(taskId, "setup-headless-log"),
	};
}

export interface HeadlessScriptRun {
	files: CleanupScriptFiles;
	script: string;
	cwd: string;
	env: Record<string, string>;
	timeoutMs: number;
}

/** Runs `script` in the user's shell with stdin closed and both streams in `files.log`. The log is left for the caller. */
export async function runHeadlessScript(run: HeadlessScriptRun): Promise<CleanupOutcome> {
	const dialect = launchDialect();
	removeCleanupRunFiles(run.files, ["status", "log"]);
	createPrivateRunOutputFiles(run.files);
	let fd: number | null = null;
	try {
		await writeLaunchScript(run.files.body, `${[...dialect.header(), run.script].join("\n")}\n`, { private: true });
		const spec = dialect.scriptLaunch(run.files.body, { shellPath: getUserShell(), cwd: run.cwd, env: run.env });
		// One descriptor for both streams: two would each write from offset 0 over the other.
		fd = openSync(run.files.log, "a");
		const proc = spawn([spec.executable, ...spec.argv], { cwd: run.cwd, env: run.env, stdin: "ignore", stdout: fd, stderr: fd });
		let timer: ReturnType<typeof setTimeout> | undefined;
		const timedOut = new Promise<"timed-out">((resolve) => (timer = setTimeout(() => resolve("timed-out"), run.timeoutMs)));
		const settled = await Promise.race([proc.exited, timedOut]);
		clearTimeout(timer);
		if (settled === "timed-out") {
			proc.kill(9);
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
		removeCleanupRunFiles(run.files, ["body", "status"]);
	}
}
