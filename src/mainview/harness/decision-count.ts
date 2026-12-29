import type { HarnessApproval, HarnessConversation, HarnessQuestion } from "../../shared/harness-conversation";

/** An expired batch has no Run left: it is a record in the stream, not something to act on. */
export function waitingApproval(conversation: Pick<HarnessConversation, "approval">): HarnessApproval | null {
	return conversation.approval && !conversation.approval.expired ? conversation.approval : null;
}

/** The open questions that wait for the user: a coordinator answers the others first. */
export const forUser = (open: readonly HarnessQuestion[]): HarnessQuestion[] => open.filter((question) => !question.coordinator);

/** How many decisions wait on the user: the live approval batch, who pays, and each open question. */
export function pendingDecisions(conversation: Pick<HarnessConversation, "approval" | "questions" | "composer">): number {
	return (waitingApproval(conversation) ? 1 : 0) + (conversation.composer.payment ? 1 : 0) + forUser(conversation.questions.open).length;
}

/**
 * Per task, the waiting counts the last loaded conversation showed, for chrome that is on screen
 * while no Session panel is (its dock tab, the Show rail). Any view holding the conversation publishes.
 */
const counts = new Map<string, { total: number; questions: number; topics: number; answers: readonly string[] }>();
const NO_ANSWERS: readonly string[] = [];
/** Coordinator chats: their questions wait in the Topics tab, not among the Session tab's decisions. */
const topicChats = new Set<string>();
const listeners = new Set<() => void>();
const changed = () => {
	for (const listener of listeners) listener();
};

export function publishDecisionCount(taskId: string, total: number, questions = 0, topics = 0, answers = NO_ANSWERS): void {
	const known = counts.get(taskId) ?? { total: 0, questions: 0, topics: 0, answers: NO_ANSWERS };
	if (known.total === total && known.questions === questions && known.topics === topics && known.answers.join() === answers.join()) return;
	if (total === 0 && topics === 0 && answers.length === 0) counts.delete(taskId);
	else counts.set(taskId, { total, questions, topics, answers });
	changed();
}

export function setTopicsChat(taskId: string, on: boolean): void {
	if (topicChats.has(taskId) === on) return;
	if (on) topicChats.add(taskId);
	else topicChats.delete(taskId);
	changed();
}

export function decisionCount(taskId: string): number {
	const known = counts.get(taskId);
	return known ? known.total - (topicChats.has(taskId) ? known.questions : 0) : 0;
}

/** The Topics tab's badge and the line above the composer: how many topics are For you. */
export function topicCount(taskId: string): number {
	return counts.get(taskId)?.topics ?? 0;
}

/** Finished topics with an unread answer, newest first: a dot on the Topics tab and a line above the composer. */
export function unreadAnswerTopics(taskId: string): readonly string[] {
	return counts.get(taskId)?.answers ?? NO_ANSWERS;
}

export function subscribeDecisionCounts(onChange: () => void): () => void {
	listeners.add(onChange);
	return () => listeners.delete(onChange);
}

/** Tests only. */
export function resetDecisionCounts(): void {
	counts.clear();
	topicChats.clear();
}
