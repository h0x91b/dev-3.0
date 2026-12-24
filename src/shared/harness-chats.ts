/** The full summary stays with this conversation's ledger, outside the board record. */
export interface ChatHandoff {
	state: "preparing" | "ready" | "partial" | "failed";
	error?: string;
	ownerPid?: number;
	/** ISO time the summary started, so a reopened view shows the true wait. Older records lack it. */
	startedAt?: string;
}

export interface HarnessChat {
	id: string;
	configId: string;
	accountId: string;
	accountLabel: string;
	harnessThinkingLevel?: string | null;
	/** What paid when its account was chosen (see `Task.harnessPayment`). */
	harnessPayment?: import("./harness-accounts").ChatPayment | null;
	/** Started in Bypass, or picked, on someone else's code (see `Task.foreignBypass`). */
	foreignBypass?: boolean;
	/** This chat's own token limits, over the ones every chat shares. */
	harnessContextBudget?: import("./harness-context-budget").HarnessContextBudget | null;
	/** Who does a subagent role in this chat, over the choices every chat shares. */
	harnessSubagentRoles?: import("./harness-subagent-roles").SubagentRoleChoices;
	handoff?: ChatHandoff;
	continuationError?: string;
	/**
	 * Migrate to dev3: become primary once the summary is ready, if the primary is still `from` (null = the terminal).
	 * Cleared when the handoff settles and by any explicit Make primary, so a late summary never overrides a newer choice.
	 */
	promoteOnHandoff?: { from: string | null };
}

const separator = "_chat_";

/** Only harness RPCs, streams and session files use this key. The board and worktree keep their original id. */
export function harnessConversationKey(taskId: string, chatId?: string | null): string {
	if (chatId == null) return taskId;
	if (!/^[a-zA-Z0-9-]+$/.test(chatId) || taskId.includes(separator)) throw new Error("Invalid conversation id");
	return taskId + separator + chatId;
}

export function harnessOwnerTaskId(key: string): string {
	return key.split(separator, 1)[0];
}

export function harnessChatId(key: string): string | undefined {
	const at = key.indexOf(separator);
	if (at === -1) return undefined;
	const id = key.slice(at + separator.length);
	if (harnessConversationKey(key.slice(0, at), id) !== key) throw new Error("Invalid conversation id");
	return id;
}
