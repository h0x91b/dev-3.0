import type { Task } from "../shared/types";
import { isScratchPlaceholderDescription } from "./board-operations/task-metadata";
import { createLogger } from "./logger";

const log = createLogger("harness-launch-prompt");

const launchPromptsSettledAt = new Map<string, number>();

/** Whether the launch description step of the task finished at or after `since`: the launch handoff waits for it so the description goes first. */
export function launchPromptSettledSince(taskId: string, since: number): boolean {
	const settledAt = launchPromptsSettledAt.get(taskId);
	return settledAt !== undefined && settledAt >= since;
}

/**
 * A dev3 variant just started from To Do: its description is its first message, as a terminal agent's launch prompt is
 * (decision B), ahead of anything a peer queued while it started. A scratch placeholder sends nothing: the task waits
 * for the user. A failure leaves the task started and says on its card that the description never went out.
 */
export async function queueHarnessLaunchPrompt(task: Task): Promise<void> {
	try {
		await sendLaunchPrompt(task);
	} finally {
		launchPromptsSettledAt.set(task.id, Date.now());
	}
}

async function sendLaunchPrompt(task: Task): Promise<void> {
	if (!task.description.trim() || isScratchPlaceholderDescription(task.description)) return;
	try {
		await (await import("./rpc-handlers/harness-conversation")).enqueueHarnessPrompt(task, task.description, { first: true });
	} catch (error) {
		const reason = `The task's description could not be sent to its agent: ${String((error as Error)?.message ?? error)}`;
		log.warn("Could not queue a dev3 variant's description", { taskId: task.id.slice(0, 8), error: String(error) });
		try {
			const { applyHarnessTurnChange } = await import("./harness-turn-status");
			await applyHarnessTurnChange({ projectId: task.projectId, taskId: task.id }, { kind: "ended", outcome: "error", error: reason });
		} catch (statusError) {
			log.warn("Could not mark a dev3 variant's unsent description", { taskId: task.id.slice(0, 8), error: String(statusError) });
		}
	}
}
