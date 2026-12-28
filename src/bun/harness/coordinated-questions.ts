/**
 * A question of a task under a coordinator: it goes to the coordinator first and to the user when that one cannot settle
 * it, asks to, or says nothing in time. The asking task's own ledger is the only judge, whoever answers.
 * decisions/2026/12/27/a-childs-question-goes-to-its-coordinator.md
 */
import type { HarnessAnswerBy, HarnessQuestion, HarnessQuestionItem, HarnessSettledQuestion } from "../../shared/harness-conversation";
import { DEFAULT_PRIORITY } from "../../shared/types/task-priority";
import type { HarnessAskCall } from "./ask-user";
import { saidIn, typedInTopic } from "./discussions";
import { currentConversation, type LedgerRecord } from "./ledger";
import { MAX_ANSWER_CHARS, questionState } from "./questions";

const MINUTE = 60_000;
/** How long the coordinator has before the user is asked. Work that is stuck waits less. */
const HOLD_MS = 15 * MINUTE;
const URGENT_HOLD_MS = 5 * MINUTE;
/** How often dev3 looks whether the coordinator is still there. */
export const HELD_CHECK_MS = MINUTE;
/** The same once the coordinator asked the user: that question waits as long as it takes. */
export const ASKED_CHECK_MS = 5 * MINUTE;

/** The coordinator that has a question; `until` when the user is asked instead. */
export interface QuestionHolder {
	projectId: string;
	/** Its conversation's key. */
	taskId: string;
	seq: number;
	title: string;
	until: string;
	/** Its own question to the user about this one. */
	asked?: string;
}

/** Why a question the coordinator had is the user's now. */
export type PassReason = "late" | "gone" | "returned";

/** Where a coordinator's copy of a task's question came from. */
export interface QuestionSource {
	projectId: string;
	taskId: string;
	questionId: string;
	seq: number;
	title: string;
}

/** What the coordinator was asked, in its own ledger. */
export interface ReceivedQuestion {
	from: QuestionSource;
	question: string;
	options: string[];
	items?: HarnessQuestionItem[];
	recommended?: number;
}

/**
 * How long the coordinator may keep this question; null when it is the user's at once: the agent says it is reserved to
 * them, harm grows now, or it is answered by looking at pictures the coordinator cannot see.
 */
export function holdFor(call: Pick<Extract<HarnessAskCall, { action: "ask" }>, "priority" | "pictures" | "onlyUser">): number | null {
	if (call.onlyUser || call.pictures?.length || call.priority === "P0") return null;
	return call.priority === "P1" ? URGENT_HOLD_MS : HOLD_MS;
}

/** Whose words the task works on: the user's, once they wrote in it after its coordinator last did. */
export function userLeads(records: readonly LedgerRecord[]): boolean {
	for (let index = records.length - 1; index >= 0; index--) {
		const record = records[index];
		if (record.type === "led") return record.by === "user";
	}
	return false;
}

export function receivedQuestion(records: readonly LedgerRecord[], id: string): ReceivedQuestion | null {
	for (let index = records.length - 1; index >= 0; index--) {
		const record = records[index];
		if (record.type === "question-received" && record.from.questionId === id) return record;
	}
	return null;
}

/** The task's question that the coordinator's own question `id` is about. */
export function sourceOfQuestion(records: readonly LedgerRecord[], id: string): QuestionSource | null {
	const asked = records.find((record) => record.type === "question-asked" && record.id === id);
	return asked?.type === "question-asked" ? asked.from ?? null : null;
}

/** The coordinator's own question about question `id`, whatever became of either. */
export function copyOfQuestion(records: readonly LedgerRecord[], id: string): { projectId: string; taskId: string; asked: string } | null {
	let holder: Omit<QuestionHolder, "asked"> | undefined;
	let asked: string | undefined;
	for (const record of records) {
		if (record.type === "question-asked" && record.id === id) holder = record.coordinator;
		else if (record.type === "question-fronted" && record.id === id) asked = record.asked;
	}
	return holder && asked ? { projectId: holder.projectId, taskId: holder.taskId, asked } : null;
}

/** Questions of this conversation the coordinator asked the user about. */
export function frontedQuestions(records: readonly LedgerRecord[]): string[] {
	return currentConversation(records).flatMap((record) => (record.type === "question-fronted" ? [record.id] : []));
}

/** Whether the user was ever asked question `id` in the task itself: what the coordinator had alone took none of their time. */
export function reachedUser(records: readonly LedgerRecord[], id: string): boolean {
	return !records.some((record) => record.type === "question-asked" && record.id === id && record.coordinator)
		|| records.some((record) => record.type === "question-passed" && record.id === id);
}


function itemLines(items: readonly HarnessQuestionItem[]): string {
	return items.map((item, index) => {
		const options = item.options.map((option) => `   - ${option}${option === item.recommended ? " (the task advises this)" : ""}`);
		return [`${index + 1}. ${item.question}${item.multiple ? " (several options may be picked)" : ""}`, ...options].join("\n");
	}).join("\n");
}

/** What the coordinator reads. `ref`: the asking task, as it resolves on the coordinator's board. */
export function questionForCoordinator(question: HarnessQuestion, ref: string, minutes: number): string {
	const options = question.options.map((option, index) => `- ${option}${index === question.recommended ? " (the task advises this)" : ""}`).join("\n");
	return `[dev3] ${ref} asked the user a question. You lead this task, so it came to you first. Question ${question.id}, ${question.priority ?? DEFAULT_PRIORITY}${question.waits ? `; waits for it: ${question.waits}` : ""}.

${question.question}${question.items ? `\n${itemLines(question.items)}` : options ? `\nOptions:\n${options}` : ""}

Do one of these within ${minutes} minutes:
- The user already said it in this chat: answer_task_question with by "user_words".
- It is yours to decide under WHAT YOU DECIDE YOURSELF: answer_task_question with by "own_decision". It is recorded in "Decided for you"; no report_decision is needed.
- Anything else, and always money, deleting data, releases, access and other people's PRs: ask_user with taskQuestionId "${question.id}". The user's answer goes back to the task by itself.
A dev3 message does not answer it. If you do nothing, dev3 asks the user on the task's own card. The task waits for the answer: send it nothing else about it.`;
}

/** How the coordinator's answer reads to the asking agent: never as the user's word when it is not. */
export function answeredBy(by: HarnessAnswerBy, answer: string): string {
	const who = `Your coordinator (seq:${by.seq})`;
	if (by.words === "own") return `${answer}\n\n${who} decided this itself${by.why ? `: ${by.why}` : "."}\nIt is not the user's word and grants nothing reserved to them.`;
	if (by.words === "quoted") return `${answer}\n\n${who} answered from what the user already said: "${by.quote ?? ""}"`;
	return `${answer}\n\nThe user answered this in the chat of ${who.replace("Your", "your")}${by.askedAs ? `, where it was asked as: "${by.askedAs}"` : "."}`;
}

/** What else the user typed in the topic of the coordinator's question `copy` before they answered it. `clear`: it can only be about that question. */
function wordsBeside(records: readonly LedgerRecord[], copy: HarnessSettledQuestion): { typed: string[]; clear: boolean } {
	const { topicId } = copy;
	const askedAt = new Map(records.flatMap((record) => (record.type === "question-asked" ? [[record.id, record.at] as const] : [])));
	const since = askedAt.get(copy.id);
	if (!topicId || !since) return { typed: [], clear: true };
	const typed = typedInTopic(records, topicId, since, copy.at).filter(({ text }) => !copy.answer?.includes(text));
	const task = sourceOfQuestion(records, copy.id)?.taskId;
	const { open, settled } = questionState(records);
	const others = [...open, ...settled.filter((each) => each.at >= since)].some((each) => each.topicId === topicId && (askedAt.get(each.id) ?? "") <= copy.at && sourceOfQuestion(records, each.id)?.taskId !== task);
	// What the coordinator had replied to may be over already.
	return { typed: typed.map(({ text }) => text), clear: !others && !typed.some(({ answered }) => answered) };
}

const withCondition = (answer: string, words: readonly string[]) => `${answer}\n\nBefore this answer the user also wrote to your coordinator in its topic. Follow any condition in it; by itself it permits nothing:\n${words.map((each) => `“${each}”`).join("\n")}`;

/**
 * The user's answer to the coordinator's question `copy`, as the task that asked gets it: a condition typed beside it goes
 * along. Null while it is not clear what those words are about: the coordinator says which of them are for the task.
 */
export function passedAnswer(records: readonly LedgerRecord[], copy: HarnessSettledQuestion): string | null {
	const answer = copy.answer ?? "";
	const { typed, clear } = wordsBeside(records, copy);
	if (!typed.length) return answer;
	const full = withCondition(answer, typed);
	if (clear && full.length <= MAX_ANSWER_CHARS) return full;
	// Settled with a quote, the coordinator has read those words and chosen among them.
	return copy.fromChat ? answer : null;
}

/** A withheld answer once the coordinator chose `quote`, the condition for that task; null when the user did not write it there. */
export function clearedAnswer(records: readonly LedgerRecord[], copy: HarnessSettledQuestion, quote: string | undefined): string | null {
	if (!quote) return copy.answer ?? "";
	return saidIn(wordsBeside(records, copy).typed, quote) ? withCondition(copy.answer ?? "", [quote]) : null;
}

/** The task's question whose answer, given on the coordinator's question `id`, waits for the coordinator; null when none does. */
export function withheldFor(records: readonly LedgerRecord[], id: string): string | null {
	const from = sourceOfQuestion(records, id);
	const copy = from && questionState(records).settled.find((each) => each.id === id && each.outcome === "answered");
	return copy && passedAnswer(records, copy) === null ? from.questionId : null;
}

/** What the coordinator reads under such an answer. */
export const withheldText = (questionId: string) => `\n\n[dev3] The task has NOT got this answer to its question ${questionId}. The user also wrote in this topic, and those words may be about another matter. Decide which of them set a condition for that task, then call answer_task_question with questionId "${questionId}", by "user_answer" and quote: that condition word for word, or no quote when there is none. Until then the task waits. In doubt, ask the user.`;

/** One line per decision; a sheet's answers name their items. */
export function joinedAnswer(items: readonly HarnessQuestionItem[] | undefined, answers: readonly string[]): string {
	return items ? items.map((item, index) => `${index + 1}. ${item.question}\n   → ${answers[index]}`).join("\n") : answers[0];
}
