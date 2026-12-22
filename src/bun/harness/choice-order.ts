import { harnessOwnerTaskId } from "../../shared/harness-chats";

const chains = new Map<string, Promise<unknown>>();

/**
 * Model, effort and account edits of one task apply one at a time, in the order they arrive. Held effort slider
 * keys send several at once, and parallel read-modify-writes once left an older pick stored, which the next turn then ran.
 * Keyed by the owner task: its chats are stored on the same record.
 */
export function inChoiceOrder<T>(ids: { projectId: string; taskId: string }, run: () => Promise<T>): Promise<T> {
	const key = `${ids.projectId}:${harnessOwnerTaskId(ids.taskId)}`;
	const next = (chains.get(key) ?? Promise.resolve()).then(run, run);
	const tail = next.then(
		() => undefined,
		() => undefined,
	);
	chains.set(key, tail);
	void tail.then(() => {
		if (chains.get(key) === tail) chains.delete(key);
	});
	return next;
}

/** Settles once every edit already sent for the task is stored, without joining the line: a send reads what they wrote. */
export function afterChoices(ids: { projectId: string; taskId: string }): Promise<void> {
	return chains.get(`${ids.projectId}:${harnessOwnerTaskId(ids.taskId)}`)?.then(() => undefined) ?? Promise.resolve();
}
