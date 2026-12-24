import type { HarnessApproval, HarnessConversation } from "../../shared/harness-conversation";

/** An expired batch has no Run left: it is a record in the stream, not something to act on. */
export function waitingApproval(conversation: Pick<HarnessConversation, "approval">): HarnessApproval | null {
	return conversation.approval && !conversation.approval.expired ? conversation.approval : null;
}

/** How many decisions wait on the user: the live approval batch, who pays, and each open question. */
export function pendingDecisions(conversation: Pick<HarnessConversation, "approval" | "questions" | "composer">): number {
	return (waitingApproval(conversation) ? 1 : 0) + (conversation.composer.payment ? 1 : 0) + conversation.questions.open.length;
}

/**
 * Per task, the waiting count the last loaded conversation showed, for chrome that is on screen
 * while no Session panel is (its dock tab, the Show rail). Any view holding the conversation publishes.
 */
const counts = new Map<string, number>();
const listeners = new Set<() => void>();

export function publishDecisionCount(taskId: string, count: number): void {
	if ((counts.get(taskId) ?? 0) === count) return;
	if (count === 0) counts.delete(taskId);
	else counts.set(taskId, count);
	for (const listener of listeners) listener();
}

export function decisionCount(taskId: string): number {
	return counts.get(taskId) ?? 0;
}

export function subscribeDecisionCounts(onChange: () => void): () => void {
	listeners.add(onChange);
	return () => listeners.delete(onChange);
}

/** Tests only. */
export function resetDecisionCounts(): void {
	counts.clear();
}
