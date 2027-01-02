import { topicsOn } from "../../shared/coordinator-questions";
import { isDev3Variant } from "../../shared/dev3-agent";
import { harnessChatId } from "../../shared/harness-chats";
import type { HarnessConversation, HarnessQuestion, HarnessQuestions, HarnessSettledQuestion } from "../../shared/harness-conversation";
import type { HarnessDiscussion, TopicTurn } from "../../shared/harness-discussions";
import { plainRefs } from "../../shared/task-refs";
import { otherOpenPullRequests } from "../../shared/task-pull-requests";
import { AGENT_TIME_STATUSES, comparePriority, DEFAULT_PRIORITY, isCoordinatorTask, type Task, type TaskPRBadgeInfo, type TaskPriority, TERMINAL_STATUSES } from "../../shared/types";
import { userTextWithoutMarks } from "../../shared/user-quotes";
import type { TranslationKey } from "../i18n";
import { taskPrState } from "../utils/taskFacets";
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

/** Every topic of the conversation. */
export function deriveTopics(discussions: readonly HarnessDiscussion[] | undefined, questions: HarnessQuestions): Topic[] {
	const topics = new Map<string, Topic>((discussions ?? []).map((discussion) => [discussion.id, { key: discussion.id, discussion, open: [], settled: [], at: "" }]));
	for (const question of questions.open) {
		const key = questionTopicKey(question);
		let topic = topics.get(key);
		if (!topic) topics.set(key, (topic = { key, open: [], settled: [], at: "" }));
		topic.open.push(question);
	}
	for (const question of questions.settled) if (question.topicId) topics.get(question.topicId)?.settled.push(question);
	for (const topic of topics.values()) {
		const times = [topic.discussion?.at, ...(topic.discussion?.messages.map((message) => message.at) ?? []), ...topic.open.map((question) => question.at), ...topic.settled.map((question) => question.at)];
		topic.at = times.reduce<string>((last, at) => (at && at > last ? at : last), "");
	}
	return [...topics.values()];
}

/** Where the host's turn puts a thread; without one a topic is its questions. */
export function topicPlace({ discussion, open }: Topic): TopicPlace {
	if (!discussion) return open.length > 0 ? "user" : "none";
	return discussion.turn ?? "none";
}

/** Why a topic is on the agent, as its card says it; `number`: the open PR it waits for. `prs`: their live state. */
export function topicWorkReason({ discussion }: Pick<Topic, "discussion">, tasks: readonly Task[], projectId: string, prs: ReadonlyMap<string, TaskPRBadgeInfo>): { key: TranslationKey; number?: number } {
	// No reason: no run is on the user's message, the host has not answered their act yet, or it is an older one.
	if (discussion?.turn !== "agent" || !discussion.work) return { key: "topics.waitsAgent" };
	if (discussion.work !== "said") return { key: discussion.work === "message" ? "topics.workMessage" : "topics.workAnswer" };
	const open = tasks.filter((task) => task.projectId === projectId && task.seq === discussion.taskSeq && !TERMINAL_STATUSES.includes(task.status));
	for (const task of open) {
		const live = prs.get(task.id);
		const current = live?.number ?? task.prNumber ?? null;
		const number = current !== null && taskPrState(task, current, live?.mergeState?.state) === "open" ? current : otherOpenPullRequests(task, current ?? 0)[0];
		if (number !== undefined) return { key: "topics.workPr", number };
	}
	if (!open.length) return { key: "topics.workOwed" };
	return { key: open.some((task) => AGENT_TIME_STATUSES.includes(task.status)) ? "topics.workTask" : "topics.waitsAgent" };
}

/** A finished topic with an answer not seen yet; one the user closed himself owes him no news. */
export function finishedUnread(taskId: string, discussion: HarnessDiscussion): boolean {
	const closedByUser = !!discussion.resolvedAt && !discussion.resolvedBy;
	return (discussion.turn ?? "none") === "none" && !closedByUser && discussionUnread(taskId, discussion);
}

/** What For you and In progress are ordered by within one priority, the longest there first. */
export function turnSince({ discussion, open }: Topic): string {
	return discussion ? (discussion.turnAt ?? "") : (open[0]?.at ?? "");
}

/** Its most serious open question's; one with nothing asked stands among the ordinary ones. */
export const topicPriority = ({ open }: Topic): TaskPriority => open.map((question) => question.priority ?? DEFAULT_PRIORITY).sort(comparePriority)[0] ?? DEFAULT_PRIORITY;

/** What is For you: the tab's badge, the Show rail and the line above the composer count it. */
export function waitingTopicCount({ discussions, questions }: Pick<HarnessConversation, "discussions" | "questions">): number {
	if (!topicsOn(coordinatorQuestionsNow())) return 0;
	return deriveTopics(discussions, questions).filter((topic) => topicPlace(topic) === "user").length;
}

/** Finished topics with an answer not read yet, the newest answer first. */
export function unreadAnswers(taskId: string, { discussions }: Pick<HarnessConversation, "discussions">): string[] {
	if (!topicsOn(coordinatorQuestionsNow())) return [];
	const answeredAt = ({ messages }: HarnessDiscussion) => messages.filter((message) => message.from === "agent").pop()?.at ?? "";
	return (discussions ?? []).filter((each) => finishedUnread(taskId, each)).sort((a, b) => answeredAt(b).localeCompare(answeredAt(a))).map((each) => each.id);
}

const oneLine = (text: string) => text.replace(/\s+/g, " ").trim();

/** What a topic goes by without a task: its title, else the user's first words, else its question.
 * `picture` names one that began with images only. References read as plain text. */
export function topicName({ discussion, open, settled }: Pick<Topic, "discussion" | "open" | "settled">, picture: string): string {
	const first = discussion?.messages.find((message) => message.from === "user") ?? discussion?.messages[0];
	return plainRefs(oneLine(discussion?.title || (first && (userTextWithoutMarks(first.text).trim() || picture)) || open[0]?.question || settled[0]?.question || discussion?.anchor?.quote || ""));
}
