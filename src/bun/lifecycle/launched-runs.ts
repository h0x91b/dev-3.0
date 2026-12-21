import type { LifecycleEvent } from "./events";

/**
 * A preparation whose terminal agent already started, while the card still says Preparing because
 * saving that has not landed yet (decisions/2026/12/21/bound-post-session-launch-tail.md). Cancel
 * preparation must not stop that agent; the save is retried from the recorded success.
 * In memory only: after a restart, boot reconciliation turns a live session into a running card.
 */
type PreparationSucceeded = Extract<LifecycleEvent, { type: "preparationSucceeded" }>;

export interface LaunchedRun {
	runId: string;
	succeeded: PreparationSucceeded;
	failedSaves: number;
}

const runs = new Map<string, LaunchedRun>();

export const AGENT_ALREADY_RUNNING_CANCEL_ERROR =
	"This task's agent is already running, so dev3 did not stop it. dev3 has not saved yet that the task started and keeps trying; the card leaves Preparing once it does. To stop the agent, move the task to Cancelled.";

export const PREPARED_PERSIST_FAILED_REASON =
	"dev3 could not save that this task started. Its agent keeps running and you can open it; dev3 keeps trying to save it. Cancel preparation will not stop the agent; to stop it, move the task to Cancelled.";

export function noteLaunchedRun(taskId: string, succeeded: PreparationSucceeded): void {
	runs.set(taskId, { runId: succeeded.runId, succeeded, failedSaves: 0 });
}

export function launchedRun(taskId: string, runId: string): LaunchedRun | undefined {
	const run = runs.get(taskId);
	return run?.runId === runId ? run : undefined;
}

/** Without `runId`, forgets whichever run the task had: its terminal is going away. */
export function forgetLaunchedRun(taskId: string, runId?: string): void {
	if (runId === undefined || runs.get(taskId)?.runId === runId) runs.delete(taskId);
}

/** What Cancel preparation dispatches: the recorded start of an agent already running, else the cancel itself. */
export function cancelPreparationEvent(taskId: string, runId: string): LifecycleEvent {
	return launchedRun(taskId, runId)?.succeeded ?? { type: "preparationCancelled", runId };
}
