/**
 * A dev3 task's setup script, run headless during preparation (own-harness S6). A terminal task runs it in its pane;
 * a dev3 task has none, so the run waits here and the description goes out once it is done. A failure never stops
 * the start: the agent gets a note it reads with its context, and the user gets the badge.
 */
import type { Project, Task } from "../../shared/types";
import { dev3TaskEnv } from "../harness-task-env";
import { log, pushCliAttention } from "../rpc-handlers/shared";
import { readCleanupLogTail, removeCleanupRunFiles, type CleanupOutcome } from "./cleanup-script-run";
import { headlessSetupFiles, runHeadlessScript } from "./headless-script-run";

export const DEV3_SETUP_TIMEOUT_MS = 30 * 60_000;

export const DEV3_SETUP_FAILED_ATTENTION = "The setup script failed; the agent started anyway. See the task's notes.";

export async function runDev3Setup(project: Project, launchProject: Project, task: Task, worktreePath: string, branchName?: string | null): Promise<CleanupOutcome | null> {
	const script = launchProject.setupScript?.trim();
	if (!script) return null;
	const files = headlessSetupFiles(task.id);
	const taskId = task.id.slice(0, 8);
	log.info("Running setup script headless", { taskId });
	const env = await dev3TaskEnv(project, task, worktreePath, branchName);
	const outcome = await runHeadlessScript({ files, script, cwd: worktreePath, env, timeoutMs: DEV3_SETUP_TIMEOUT_MS });
	log.info("Headless setup script finished", { taskId, outcome: outcome.kind });
	if (outcome.kind !== "ok") await surfaceSetupFailure(project, task, outcome, await readCleanupLogTail(files));
	removeCleanupRunFiles(files);
	return outcome;
}

export function setupNoteContent(outcome: Exclude<CleanupOutcome, { kind: "ok" }>, logTail: string): string {
	const why = outcome.kind === "failed"
		? `exited with code ${outcome.exitCode}`
		: outcome.reason === "timed-out"
			? `ran past ${DEV3_SETUP_TIMEOUT_MS / 60_000} minutes and was stopped`
			: `did not finish (${outcome.detail ?? outcome.reason})`;
	return [
		`The project's setup script ${why} while this task was being prepared.`,
		"Dependencies or generated files it provides may be missing. Rerun it from the worktree if the work needs them.",
		"Last output:",
		"```",
		logTail.replaceAll("```", "'''") || "(no output)",
		"```",
	].join("\n");
}

async function surfaceSetupFailure(project: Project, task: Task, outcome: Exclude<CleanupOutcome, { kind: "ok" }>, logTail: string): Promise<void> {
	const fields = { taskId: task.id.slice(0, 8) };
	try {
		const [{ addNote }, { boardPorts }, { AGENT_ACTOR }] = await Promise.all([
			import("../board-operations/task-notes"),
			import("../board-operations/runtime"),
			import("../board-operations/types"),
		]);
		await addNote({ ...boardPorts, push: () => {} }, project, task.id, setupNoteContent(outcome, logTail), AGENT_ACTOR);
	} catch (error) {
		log.warn("Could not record the setup-script failure note", { ...fields, error: String(error) });
	}
	pushCliAttention({ taskId: task.id, projectId: project.id, reason: DEV3_SETUP_FAILED_ATTENTION });
}
