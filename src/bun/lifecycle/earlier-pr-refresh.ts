import type { Project, Task } from "../../shared/types";
import { applyEarlierPullRequestStates, earlierPullRequestsToRefresh } from "../../shared/task-pull-requests";
import * as data from "../data";
import * as github from "../github";
import { getPushMessage, log } from "../rpc-handlers/shared";

/**
 * How often the background poll re-reads a task's earlier PRs that are still OPEN.
 * Nothing on screen shows their CI or reviews, so only the merge/close itself matters.
 */
export const EARLIER_PR_REFRESH_INTERVAL_MS = 15 * 60_000;

// taskId -> when its earlier PRs were last asked about, answered or not.
const lastRefreshAt = new Map<string, number>();

/**
 * Re-read the task's earlier PRs (the ones a follow-up PR replaced) and save their
 * current state. One metadata-only request for all of them; MERGED ones are never
 * asked again. `force` (Refresh PR status) skips the interval and re-reads CLOSED too.
 */
export async function refreshEarlierPullRequests(project: Project, task: Task, options: { force?: boolean } = {}): Promise<Task | null> {
	const force = options.force === true;
	if (!task.worktreePath) return null;
	const numbers = earlierPullRequestsToRefresh(task, force);
	if (numbers.length === 0) return null;
	const now = Date.now();
	const last = lastRefreshAt.get(task.id);
	if (!force && last !== undefined && now - last < EARLIER_PR_REFRESH_INTERVAL_MS) return null;
	lastRefreshAt.set(task.id, now);

	const states = await github.readPullRequestStates(project, task.worktreePath, numbers);
	if (!states || states.size === 0) return null;
	const { task: updated, result: changed } = await data.updateTaskWith(project, task.id, (fresh) => {
		const pullRequests = applyEarlierPullRequestStates(fresh, states);
		return { updates: pullRequests ? { pullRequests } : {}, result: pullRequests !== null };
	});
	if (!changed) return null;
	log.info("Earlier PR states refreshed", { taskId: task.id.slice(0, 8), prs: states.size });
	getPushMessage()?.("taskUpdated", { projectId: project.id, task: updated });
	return updated;
}

/** Drop the schedule of tasks the poll no longer follows. */
export function forgetEarlierPrRefreshExcept(liveTaskIds: ReadonlySet<string>): void {
	for (const taskId of lastRefreshAt.keys()) if (!liveTaskIds.has(taskId)) lastRefreshAt.delete(taskId);
}
