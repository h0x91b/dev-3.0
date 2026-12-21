import type { Task } from "../shared/types";
import { isScratchPlaceholderDescription } from "./board-operations/task-metadata";
import { createLogger } from "./logger";

const log = createLogger("harness-launch-prompt");

export type LaunchPromptOutcome = "queued" | "skipped" | "failed";

/** Outcome per preparation run, stored only for a run someone armed; null while it is pending. */
const awaited = new Map<string, LaunchPromptOutcome | null>();

/** The launch handoff arms a run before its description settles, so its note can go after the description. */
export function armLaunchPrompt(runId: string): void {
	if (!awaited.has(runId)) awaited.set(runId, null);
}

/** The settled outcome of an armed run, removed on read; null while it is still pending. */
export function takeLaunchPrompt(runId: string): LaunchPromptOutcome | null {
	const outcome = awaited.get(runId) ?? null;
	if (outcome !== null) awaited.delete(runId);
	return outcome;
}

export function releaseLaunchPrompt(runId: string): void {
	awaited.delete(runId);
}

/**
 * A dev3 variant just started: from To Do its description is its first message, as a terminal agent's launch prompt is
 * (decision B), ahead of anything a peer queued while it started. A scratch placeholder sends nothing: the task waits
 * for the user. A failure leaves the task started and says on its card that the description never went out.
 */
export async function queueHarnessLaunchPrompt(task: Task, run: { runId: string; withDescription: boolean }): Promise<void> {
	const outcome = await sendLaunchPrompt(task, run.withDescription);
	if (awaited.has(run.runId)) awaited.set(run.runId, outcome);
}

async function sendLaunchPrompt(task: Task, withDescription: boolean): Promise<LaunchPromptOutcome> {
	if (!withDescription || !task.description.trim() || isScratchPlaceholderDescription(task.description)) return "skipped";
	try {
		await (await import("./rpc-handlers/harness-conversation")).enqueueHarnessPrompt(task, task.description, { first: true });
		return "queued";
	} catch (error) {
		const reason = `The task's description could not be sent to its agent: ${String((error as Error)?.message ?? error)}`;
		log.warn("Could not queue a dev3 variant's description", { taskId: task.id.slice(0, 8), error: String(error) });
		// Not awaited: the card move goes through the lifecycle actor that is running this effect.
		void import("./harness-turn-status")
			.then(({ applyHarnessTurnChange }) => applyHarnessTurnChange({ projectId: task.projectId, taskId: task.id }, { kind: "ended", outcome: "error", error: reason }))
			.catch((statusError) => log.warn("Could not mark a dev3 variant's unsent description", { taskId: task.id.slice(0, 8), error: String(statusError) }));
		return "failed";
	}
}
