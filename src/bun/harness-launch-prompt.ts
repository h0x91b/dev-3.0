import { recordAgentLaunch } from "./agent-launch-events";
import { DEV3_AGENT_ID } from "../shared/dev3-agent";
import type { LaunchSource } from "../shared/telemetry-agent";
import type { Task } from "../shared/types";
import { isScratchPlaceholderDescription } from "./board-operations/task-metadata";
import { firstWords } from "./first-words";
import { createLogger } from "./logger";

const log = createLogger("harness-launch-prompt");

export type LaunchPromptOutcome = "queued" | "skipped" | "failed";

const MAX_OUTCOMES = 500;
/** Outcome per preparation run, oldest evicted first. */
const outcomes = new Map<string, LaunchPromptOutcome>();

/** The outcome the start recorded for a preparation run, removed on read; null while it has not settled. */
export function takeLaunchPrompt(runId: string): LaunchPromptOutcome | null {
	const outcome = outcomes.get(runId) ?? null;
	outcomes.delete(runId);
	return outcome;
}

function recordLaunchPrompt(runId: string, outcome: LaunchPromptOutcome): void {
	outcomes.delete(runId);
	outcomes.set(runId, outcome);
	while (outcomes.size > MAX_OUTCOMES) outcomes.delete(outcomes.keys().next().value!);
}

/**
 * A dev3 variant just started: from To Do its description is its first message, as a terminal agent's launch prompt is
 * (decision B), ahead of anything a peer queued while it started. A scratch placeholder sends
 * nothing. A coordinator dev3 opened takes it as the user's own message, whose words may start a job. A failure leaves the task started and says on its card that the description never went out.
 */
export async function queueHarnessLaunchPrompt(task: Task, run: { runId: string; withDescription: boolean; launchSource?: LaunchSource }): Promise<void> {
	const outcome = await sendLaunchPrompt(task, run.withDescription);
	recordLaunchPrompt(run.runId, outcome);
	// A scratch chat starts empty. A reopen keeps the same chat.
	if (run.withDescription && outcome !== "failed") recordAgentLaunch(DEV3_AGENT_ID, run.launchSource ?? "person");
}

async function sendLaunchPrompt(task: Task, withDescription: boolean): Promise<LaunchPromptOutcome> {
	if (!withDescription || !task.description.trim() || isScratchPlaceholderDescription(task.description)) return "skipped";
	try {
		await (await import("./rpc-handlers/harness-conversation")).enqueueHarnessPrompt(task, await firstWords(task), { ...(task.quietStart ? { origin: "user" as const } : { first: true }), ...(task.coordinatorJob ? { userLeads: true as const } : {}) });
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
