/**
 * A start that took back the task's folder kept from an interrupted run
 * (decisions/2026/12/21/adopt-retained-task-worktree.md). Its agent gets this fixed
 * note instead of the task's brief, so the earlier assignment is never sent again,
 * and a pending launch handoff (which tells the agent to carry out the brief) stays undelivered.
 * In memory only: the handoff is given up on, for good, right after the start that this run recovered.
 */
export const RECOVERED_LAUNCH_NOTE = [
	"dev3 took back this task's folder from an earlier run that was interrupted. It still holds that run's uncommitted changes.",
	"Do not edit, commit, delete or run anything else. Run git status, tell the user which changes are kept, then wait for their instructions.",
	"The project's setup script was not run for this recovery. The task's assignment is on its card; do not start it again on your own.",
].join(" ");

const recovered = new Set<string>();

export function markRecoveredLaunch(taskId: string, isRecovered: boolean): void {
	if (isRecovered) recovered.add(taskId);
	else recovered.delete(taskId);
}

export function isRecoveredLaunch(taskId: string): boolean {
	return recovered.has(taskId);
}
