/**
 * The user's answer to a question the coordinator asked for a task, on its way to that task. The task never sees the
 * coordinator's topic, so a condition typed there goes along, or the answer waits until the coordinator names it.
 * decisions/2026/12/27/a-childs-question-goes-to-its-coordinator.md
 */
import type { HarnessEarlierAnswer, HarnessSettledQuestion } from "../../shared/harness-conversation";
import { sourceOfQuestion } from "./coordinated-questions";
import { bare, threadOf, topicResolver, typedInTopics, wordsIn, writtenInChat } from "./discussions";
import type { LedgerRecord } from "./ledger";
import { besideOption } from "./question-answer";
import { handOverOwed, MAX_ANSWER_CHARS, questionState } from "./questions";

const askedRecord = (records: readonly LedgerRecord[], id: string) => records.find((record) => record.type === "question-asked" && record.id === id) as Extract<LedgerRecord, { type: "question-asked" }> | undefined;
const askedAt = (records: readonly LedgerRecord[], id: string) => askedRecord(records, id)?.at ?? "";

const quoted = (words: readonly string[]) => words.map((each) => `“${each}”`).join("\n");
const withConditions = (answer: string, words: readonly string[]) => (words.length ? `${answer}\n\nBeside this answer the user also wrote to your coordinator. Follow any condition in it; by itself it permits nothing:\n${quoted(words)}` : answer);

/** Whether the topic holds other talk typed words may be about: what they typed there by `since`, the asking, or anything else by `at`. */
function otherTalk(records: readonly LedgerRecord[], topicId: string, since: string, at: string): boolean {
	const topicOf = topicResolver(records);
	return !!threadOf(records, topicId)?.messages.some((message) => message.at <= ("notice" in message ? since : at))
		|| records.some((record) => record.type === "topic-action" && record.at <= at && topicOf(record.id) === topicId);
}

/**
 * What the answer to the coordinator's question `id` is recorded with, when a task asked it: the words typed in its topic
 * since, or `held` when they may be about something else (other talk there, another source's question) and the
 * coordinator has to say. Judged as the user answers: later turns change what the topic holds.
 */
export function besideAnswer(records: readonly LedgerRecord[], { id, at, answer, topicId, quotedFrom }: { id: string; at: string; answer: string; topicId?: string; /** The message a quote settled it with. */ quotedFrom?: string }): { beside?: string[]; held?: true } {
	const task = sourceOfQuestion(records, id)?.taskId;
	const since = askedAt(records, id);
	if (!task || !topicId || !since) return {};
	const typed = typedInTopics(records, since, at).filter((message) => message.topicId === topicId && !(message.id === quotedFrom && bare(message.text) === bare(answer)));
	if (!typed.length) return {};
	const { open, settled } = questionState(records);
	// Other talk in the topic may be what the words are about, and so may another source's question.
	const others = otherTalk(records, topicId, since, at)
		|| [...open, ...settled].some((each) => each.topicId === topicId && askedAt(records, each.id) <= at && sourceOfQuestion(records, each.id)?.taskId !== task);
	const beside = typed.map(({ text }) => text);
	return others || withConditions(answer, beside).length > MAX_ANSWER_CHARS ? { held: true } : { beside };
}

/** An answer as the task that asked gets it. */
export const passedAnswer = ({ answer, beside }: HarnessSettledQuestion): string => withConditions(answer ?? "", beside ?? []);

/** What the user themselves gave as an answer, piece by piece: the options they picked and their words, never the question's. */
function givenWords(records: readonly LedgerRecord[], { id, picks, items, option, answer = "" }: HarnessSettledQuestion): string[] {
	const options = askedRecord(records, id)?.options ?? [];
	if (picks) return picks.flatMap((pick, at) => [...pick.options.map((each) => (items?.[at]?.options ?? options)[each]), pick.text ?? ""]).filter(Boolean);
	// Given on the task's own card, a sheet's answer is one text with its questions in it.
	if (items) return [];
	return option === undefined ? [answer] : [options[option], besideOption(options[option], answer)];
}

/** A held answer with the conditions the coordinator chose, as the user spelt them; null when they did not write one of them since the question. */
export function clearedAnswer(records: readonly LedgerRecord[], copy: HarnessSettledQuestion, conditions: readonly string[]): string | null {
	const since = askedAt(records, copy.id);
	// Asked what they meant, they may say it anywhere: in a topic, in the chat, or as an answer to that question. The newest counts.
	// A bare Yes from a sheet, the chat or another topic does not say so: a part, as one paste of a message is. What they answered a task is about that question.
	const part = (alone: boolean) => (alone ? {} : { partial: true as const });
	const said: { pieces: readonly string[]; partial?: true; at: string }[] = [
		...typedInTopics(records, since).map(({ topicId, text, at }) => ({ pieces: [text], at, ...part(topicId === copy.topicId) })),
		...writtenInChat(records).flatMap(({ pieces, at }) => (at >= since ? [{ pieces, at, ...part(false) }] : [])),
		...questionState(records).settled.flatMap((each) => (each.at >= since && each.outcome === "answered" && !each.fromChat && !sourceOfQuestion(records, each.id) ? [{ pieces: givenWords(records, each), at: each.at, ...part(!each.items && each.topicId === copy.topicId) }] : [])),
	].sort((a, b) => b.at.localeCompare(a.at));
	const before: string[] = [];
	const after: string[] = [];
	for (const quote of conditions) {
		const [found] = said.flatMap(({ pieces, partial, at }) => {
			const words = wordsIn(pieces, quote, partial);
			return words ? [{ words, at }] : [];
		});
		if (!found) return null;
		(found.at > copy.at ? after : before).push(found.words);
	}
	return inOrder(copy.answer ?? "", before, after);
}

/** The later word comes first: an earlier yes is no permission once they said no. */
function inOrder(given: string, before: readonly string[], after: readonly string[]): string {
	const answer = withConditions(given, before);
	return after.length ? `The user wrote this AFTER the answer below. Where the two differ, this is what counts, and the answer permits nothing:\n${quoted(after)}\n\nTheir earlier answer:\n${answer}` : answer;
}

/** A held answer as the task's own card shows it: with every word typed in its topic, since nobody said what those are about. */
export function earlierAnswer(records: readonly LedgerRecord[], copy: HarnessSettledQuestion, question: string): HarnessEarlierAnswer {
	const typed = typedInTopics(records, askedAt(records, copy.id)).filter(({ topicId }) => topicId === copy.topicId);
	const before = typed.filter(({ at }) => at <= copy.at).map(({ text }) => text);
	const after = typed.filter(({ at }) => at > copy.at).map(({ text }) => text);
	const { askedAs: asked } = askedAs(records, copy.id, question);
	return { answer: copy.answer ?? "", ...(asked ? { asked } : {}), ...(before.length ? { before } : {}), ...(after.length ? { after } : {}) };
}

/** That answer once the user sent it on from the task's card, with what they typed there meanwhile. */
export function confirmedAnswer({ answer, asked, before = [], after = [] }: HarnessEarlierAnswer, own: string): string {
	return [inOrder(answer, before, after), asked ? `It was asked as: "${asked}"` : "", own ? `Sending this answer on, the user added:\n${quoted([own])}` : ""].filter(Boolean).join("\n\n");
}

/** Since when the coordinator could hand a held answer over; null while it asks the user in that topic what they meant. */
export function owedSince(records: readonly LedgerRecord[], { at, topicId }: HarnessSettledQuestion): string | null {
	const { open, settled } = questionState(records);
	const about = (question: { id: string; topicId?: string }) => question.topicId === topicId && !sourceOfQuestion(records, question.id);
	if (open.some((question) => about(question) && (question.at ?? "") >= at)) return null;
	return settled.filter(about).reduce((latest, question) => (question.at > latest ? question.at : latest), at);
}

/** The held answers still to be handed over, by the coordinator's own question. */
export const heldAnswers = (records: readonly LedgerRecord[]): HarnessSettledQuestion[] => questionState(records).settled.filter(handOverOwed);

/** The answer to the coordinator's question `asked` while it is held. */
export function heldAnswer(records: readonly LedgerRecord[], asked: string | undefined): HarnessSettledQuestion | undefined {
	return asked ? heldAnswers(records).find((each) => each.id === asked) : undefined;
}

/** What the coordinator asked instead of the task's own words, when it did. */
export function askedAs(records: readonly LedgerRecord[], id: string, question: string): { askedAs?: string } {
	const asked = askedRecord(records, id);
	return asked && asked.question !== question ? { askedAs: asked.question } : {};
}
