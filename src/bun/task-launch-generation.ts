/**
 * Which terminal launch of a task is the current one. A launch's late bookkeeping (pane bind, port env,
 * extra shell) checks its token first: a Cancel or a newer launch of the same card makes it stale.
 * In memory only: after a restart no earlier launch's tail is left running.
 */
const generations = new Map<string, number>();

/** A launch that replaces the task's terminal takes the next token, making every earlier one stale. */
export function beginTaskLaunch(taskId: string): number {
	const next = (generations.get(taskId) ?? 0) + 1;
	generations.set(taskId, next);
	return next;
}

/** The terminal is being torn down: no launch running now may still write onto the card. */
export function invalidateTaskLaunches(taskId: string): void {
	generations.set(taskId, (generations.get(taskId) ?? 0) + 1);
}

export function isCurrentTaskLaunch(taskId: string, token: number): boolean {
	return generations.get(taskId) === token;
}
