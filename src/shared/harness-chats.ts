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
	/** Its tab's number, written once a chat before it was closed (see `harnessChatNumbers`). */
	number?: number;
	configId: string;
	/** Null while it waits for the user to pick a model, or for a subscription to open. */
	accountId: string | null;
	accountLabel: string | null;
	harnessThinkingLevel?: string | null;
	/** What paid when its account was chosen (see `Task.harnessPayment`). */
	harnessPayment?: import("./harness-accounts").ChatPayment | null;
	/** What this chat uses per provider (see `Task.harnessSubscriptions`). */
	harnessSubscriptions?: import("./provider-subscriptions").TaskSubscriptions | null;
	/** Started in Bypass, or picked, on someone else's code (see `Task.foreignBypass`). */
	foreignBypass?: boolean;
	/** This chat's own token limits, over the ones every chat shares. */
	harnessContextBudget?: import("./harness-context-budget").HarnessContextBudget | null;
	/** Who does a subagent role in this chat, over the choices every chat shares. */
	harnessSubagentRoles?: import("./harness-subagent-roles").SubagentRoleChoices;
	handoff?: ChatHandoff;
	continuationError?: string;
	/**
	 * Migrate to dev3 or "make main": become primary once the summary is ready, if the primary is still `from` (null = the terminal).
	 * Cleared when the handoff settles and by any newer choice of main agent, so a late summary never overrides it.
	 * `migrate` marks Migrate to dev3 itself, which alone reads as a migration.
	 */
	promoteOnHandoff?: { from: string | null; migrate?: true };
}

export function withoutPromotion(chat: HarnessChat): HarnessChat {
	if (!chat.promoteOnHandoff) return chat;
	const { promoteOnHandoff: _cleared, ...rest } = chat;
	return rest;
}

/** What a further chat of a task starts from per provider: what its main chat, else its first one, uses now. */
export function taskSubscriptions(task: { primaryChatId?: string | null; harnessChats?: HarnessChat[] }): HarnessChat["harnessSubscriptions"] {
	const chats = task.harnessChats ?? [];
	return (chats.find(({ id }) => id === task.primaryChatId) ?? chats[0])?.harnessSubscriptions;
}

/** The number each chat's tab shows: the stored one, else the next after the chat before it. */
export function harnessChatNumbers(chats: readonly HarnessChat[]): Map<string, number> {
	let last = 0;
	return new Map(chats.map((chat) => [chat.id, (last = chat.number ?? last + 1)]));
}

/** The task's chats once `chatId` is closed. The rest keep the numbers the user knows them by. */
export function withoutChat(chats: readonly HarnessChat[], chatId: string): HarnessChat[] {
	const numbers = harnessChatNumbers(chats);
	return chats.filter((chat) => chat.id !== chatId).map((chat) => ({ ...chat, number: numbers.get(chat.id) }));
}

type TaskChats = { harnessChats?: HarnessChat[] };

/** The store update dropping every chat's pending promotion, or null when none waits. */
export function clearedPromotions(task: TaskChats): { harnessChats: HarnessChat[] } | null {
	return task.harnessChats?.some((chat) => chat.promoteOnHandoff) ? { harnessChats: task.harnessChats.map(withoutPromotion) } : null;
}

/** The migration still summarizing: a second Migrate click gets it back. */
export function pendingMigration(task: TaskChats): HarnessChat | undefined {
	return task.harnessChats?.find((chat) => chat.promoteOnHandoff?.migrate && chat.handoff?.state === "preparing");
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
