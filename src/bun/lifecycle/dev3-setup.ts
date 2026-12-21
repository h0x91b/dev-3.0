/**
 * A dev3 task's setup script, run headless during preparation (own-harness S6). A terminal task runs it in its pane;
 * a dev3 task has none, so the run waits here and the description goes out once it is done. A failure never stops
 * the start: the agent gets a note it reads with its context, and the user gets the badge. Its output stays in
 * `<taskDir>/logs/setup.log`, which the preparing view tails while it runs.
 */
import { DEV3_SETUP_TIMEOUT_MS } from "../../shared/dev3-agent";
import type { Project, Task } from "../../shared/types";
import { taskDir } from "../git";
import { dev3TaskEnv } from "../harness-task-env";
import { isTaskPreparationActive } from "../preparation-runtime";
import { log, pushCliAttention } from "../rpc-handlers/shared";
import { readCleanupLogTail, type CleanupOutcome } from "./cleanup-script-run";
import { headlessScriptFiles, runHeadlessScript } from "./headless-script-run";


export const DEV3_SETUP_FAILED_ATTENTION = "The setup script failed; the agent started anyway. See the task's notes.";

export async function runDev3Setup(
	project: Project,
	launchProject: Project,
	task: Task,
	worktreePath: string,
	runId: string,
	branchName?: string | null,
): Promise<CleanupOutcome | null> {
	const script = launchProject.setupScript?.trim();
	if (!script) return null;
	const files = headlessScriptFiles(task.id, taskDir(project, task), "setup");
	const taskId = task.id.slice(0, 8);
	log.info("Running setup script headless", { taskId });
	// Preparation provisions the starter and the ports anew; the turns after it reuse them.
	const env = await dev3TaskEnv(project, task, worktreePath, branchName, { fresh: true });
	const outcome = await runHeadlessScript({ files, script, cwd: worktreePath, env, timeoutMs: DEV3_SETUP_TIMEOUT_MS });
	log.info("Headless setup script finished", { taskId, outcome: outcome.kind });
	// A cancel kills the script: that is the user's own stop, not a failure to report.
	if (outcome.kind !== "ok" && isTaskPreparationActive(task.id, runId)) {
		await surfaceSetupFailure(project, task, outcome, await readCleanupLogTail(files), files.log);
	}
	return outcome;
}

/** The recent-notes block keeps only a note's first 1200 characters, so the output shown here fits well inside them. */
export const SETUP_NOTE_TAIL_CHARS = 700;

/** The output leads and is cut to its last lines: they explain a failure, and the agent reads only a note's start. */
export function setupNoteContent(outcome: Exclude<CleanupOutcome, { kind: "ok" }>, logTail: string, logPath: string): string {
	const why = outcome.kind === "failed"
		? `exited with code ${outcome.exitCode}`
		: outcome.reason === "timed-out"
			? `ran past ${DEV3_SETUP_TIMEOUT_MS / 60_000} minutes and was stopped`
			: `did not finish (${outcome.detail ?? outcome.reason})`;
	return [
		`The project's setup script ${why} while this task was being prepared. Last output:`,
		"```",
		lastLines(logTail.replaceAll("```", "'''"), SETUP_NOTE_TAIL_CHARS) || "(no output)",
		"```",
		`Full output: ${logPath}`,
		"Dependencies or generated files it provides may be missing. Rerun it from the worktree if the work needs them.",
	].join("\n");
}

function lastLines(text: string, maxChars: number): string {
	const kept: string[] = [];
	let length = 0;
	for (const line of text.split("\n").reverse()) {
		if (length + line.length + 1 > maxChars) break;
		kept.unshift(line);
		length += line.length + 1;
	}
	return kept.length ? kept.join("\n") : text.slice(-maxChars);
}

async function surfaceSetupFailure(
	project: Project,
	task: Task,
	outcome: Exclude<CleanupOutcome, { kind: "ok" }>,
	logTail: string,
	logPath: string,
): Promise<void> {
	const fields = { taskId: task.id.slice(0, 8) };
	try {
		const [{ addNote }, { boardPorts }, { AGENT_ACTOR }] = await Promise.all([
			import("../board-operations/task-notes"),
			import("../board-operations/runtime"),
			import("../board-operations/types"),
		]);
		await addNote({ ...boardPorts, push: () => {} }, project, task.id, setupNoteContent(outcome, logTail, logPath), AGENT_ACTOR);
	} catch (error) {
		log.warn("Could not record the setup-script failure note", { ...fields, error: String(error) });
	}
	pushCliAttention({ taskId: task.id, projectId: project.id, reason: DEV3_SETUP_FAILED_ATTENTION });
}
