/**
 * A reopen with a setup script restores its extra agents in the background, once the agent pane
 * exists. Anything that replaces or tears down the session meanwhile cancels that wait.
 */
const pending = new Map<string, symbol>();

/** Starts a wait for `taskId`, replacing — and so cancelling — any earlier one. */
export function beginSetupRestore(taskId: string): symbol {
	const token = Symbol("setup-restore");
	pending.set(taskId, token);
	return token;
}

export function setupRestoreIsCurrent(taskId: string, token: symbol): boolean {
	return pending.get(taskId) === token;
}

export function endSetupRestore(taskId: string, token: symbol): void {
	if (pending.get(taskId) === token) pending.delete(taskId);
}

export function cancelSetupRestore(taskId: string): void {
	pending.delete(taskId);
}
