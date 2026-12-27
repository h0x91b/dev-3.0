import { topicsOn } from "../../shared/coordinator-questions";
import { isDev3Variant } from "../../shared/dev3-agent";
import { harnessChatId } from "../../shared/harness-chats";
import type { HarnessConversation, HarnessQuestion, HarnessQuestions, HarnessSettledQuestion } from "../../shared/harness-conversation";
import type { HarnessDiscussion, TopicTurn } from "../../shared/harness-discussions";
import { comparePriority, DEFAULT_PRIORITY, isCoordinatorTask, type Task, type TaskPriority } from "../../shared/types";
import { userTextWithoutMarks } from "../../shared/user-quotes";
import { discussionUnread } from "./discussion-store";
import { coordinatorQuestionsNow } from "./topic-store";

/** A topic as the Topics panel shows it: a thread, the questions of it, or a question that has no thread. */
export interface Topic {
	key: string;
	discussion?: HarnessDiscussion;
	open: HarnessQuestion[];
	settled: HarnessSettledQuestion[];
	/** The time of its last event. */
	at: string;
}

/** Where a topic is listed: For you, In progress, or over (the Archive alone). */
export type TopicPlace = TopicTurn;
/** Where the user's own act takes a topic. */
export type TopicMove = Exclude<TopicPlace, "user">;

/** A coordinator's own primary dev3 Agent chat: the rule the host opens topics by. */
export function coordinatorTopics(task: Task | undefined, conversationKey: string): boolean {
	if (!topicsOn(coordinatorQuestionsNow()) || !task || !isCoordinatorTask(task) || task.foreignCode) return false;
	const chatId = harnessChatId(conversationKey);
	return isDev3Variant(task) ? chatId === undefined : !!task.primaryChatId && chatId === task.primaryChatId;
}

export const questionTopicKey = (question: Pick<HarnessQuestion, "id" | "topicId">): string => question.topicId ?? `question:${question.id}`;

/** Every topic of the conversation.
 * `drawn`: the cards this visit showed, so that a question without a thread stays one once settled. */
export function deriveTopics(discussions: readonly HarnessDiscussion[] | undefined, questions: HarnessQuestions, drawn: readonly Topic[] = []): Topic[] {
	const topics = new Map<string, Topic>((discussions ?? []).map((discussion) => [discussion.id, { key: discussion.id, discussion, open: [], settled: [], at: "" }]));
	for (const question of questions.open) {
		const key = questionTopicKey(question);
		let topic = topics.get(key);
		if (!topic) topics.set(key, (topic = { key, open: [], settled: [], at: "" }));
		topic.open.push(question);
	}
	for (const question of questions.settled) if (question.topicId) topics.get(question.topicId)?.settled.push(question);
	for (const was of drawn) {
		if (was.discussion || topics.has(was.key)) continue;
		// A settled question without a thread comes without its words: they are the ones the card showed.
		const settled = questions.settled.flatMap((each) => (questionTopicKey(each) === was.key ? [{ question: [...was.open, ...was.settled].find((known) => known.id === each.id)?.question, ...each }] : []));
		if (settled.length > 0) topics.set(was.key, { key: was.key, open: [], settled, at: "" });
	}
	for (const topic of topics.values()) {
		const times = [topic.discussion?.at, ...(topic.discussion?.messages.map((message) => message.at) ?? []), ...topic.open.map((question) => question.at), ...topic.settled.map((question) => question.at)];
		topic.at = times.reduce<string>((last, at) => (at && at > last ? at : last), "");
	}
	return [...topics.values()];
}

/** `unread`: the agent wrote in it since its card was last seen. */
export function topicPlace({ discussion, open }: Topic, unread: boolean): TopicPlace {
	// Without a thread a topic is its questions.
	if (!discussion) return open.length > 0 ? "user" : "none";
	const turn = discussion.turn ?? "none";
	if (turn !== "none") return turn;
	// News that needs nothing back shows once, unless the user closed the topic himself.
	return unread && !(discussion.resolvedAt && discussion.resolvedBy !== "agent") ? "user" : "none";
}

/** What For you and In progress are ordered by within one priority, the longest there first. */
export function turnSince({ discussion, open }: Topic, place: TopicPlace): string {
	if (!discussion) return open[0]?.at ?? "";
	// For you for its unread news alone, it waits since the agent wrote that.
	if (place === "user" && (discussion.turn ?? "none") === "none") return discussion.messages.filter((message) => message.from === "agent").pop()?.at ?? "";
	return discussion.turnAt ?? "";
}

/** Its most serious open question's; one with nothing asked stands among the ordinary ones. */
export const topicPriority = ({ open }: Topic): TaskPriority => open.map((question) => question.priority ?? DEFAULT_PRIORITY).sort(comparePriority)[0] ?? DEFAULT_PRIORITY;

/** What is For you: the tab's badge, the Show rail and the line above the composer count it. */
export function waitingTopicCount(taskId: string, { discussions, questions }: Pick<HarnessConversation, "discussions" | "questions">): number {
	if (!topicsOn(coordinatorQuestionsNow())) return 0;
	return deriveTopics(discussions, questions).filter((topic) => topicPlace(topic, !!topic.discussion && discussionUnread(taskId, topic.discussion)) === "user").length;
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** What a topic goes by without a task: its title, else the user's first words, else its question.
 * `picture` names one that began with images only. */
export function topicName({ discussion, open, settled }: Pick<Topic, "discussion" | "open" | "settled">, picture: string): string {
	const first = discussion?.messages.find((message) => message.from === "user") ?? discussion?.messages[0];
	return oneLine(discussion?.title || (first && (userTextWithoutMarks(first.text).trim() || picture)) || open[0]?.question || settled[0]?.question || discussion?.anchor?.quote || "");
}
