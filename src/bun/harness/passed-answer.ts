/**
 * The user's answer to a question the coordinator asked for a task, on its way to that task. The task never sees the
 * coordinator's topic, so a condition typed there goes along, or the answer waits until the coordinator names it.
 * decisions/2026/12/27/a-childs-question-goes-to-its-coordinator.md
 */
import type { HarnessSettledQuestion } from "../../shared/harness-conversation";
import { sourceOfQuestion } from "./coordinated-questions";
import { bare, typedInTopic, wordsIn, writtenInChat } from "./discussions";
import type { LedgerRecord } from "./ledger";
import { MAX_ANSWER_CHARS, questionState } from "./questions";

const askedRecord = (records: readonly LedgerRecord[], id: string) => records.find((record) => record.type === "question-asked" && record.id === id) as Extract<LedgerRecord, { type: "question-asked" }> | undefined;
const askedAt = (records: readonly LedgerRecord[], id: string) => askedRecord(records, id)?.at ?? "";

const quoted = (words: readonly string[]) => words.map((each) => `“${each}”`).join("\n");
const withConditions = (answer: string, words: readonly string[]) => (words.length ? `${answer}\n\nBeside this answer the user also wrote to your coordinator. Follow any condition in it; by itself it permits nothing:\n${quoted(words)}` : answer);

/**
 * What the answer to the coordinator's question `id` is recorded with, when a task asked it: the words typed in its topic
 * since, or `held` when they may be about something else and the coordinator has to say. Judged as the user answers:
 * later turns change what the topic holds.
 */
export function besideAnswer(records: readonly LedgerRecord[], { id, at, answer, topicId, quotedFrom }: { id: string; at: string; answer: string; topicId?: string; /** The message a quote settled it with. */ quotedFrom?: string }): { beside?: string[]; held?: true } {
	const task = sourceOfQuestion(records, id)?.taskId;
	const since = askedAt(records, id);
	if (!task || !topicId || !since) return {};
	const typed = typedInTopic(records, topicId, since, at).filter((message) => !(message.id === quotedFrom && bare(message.text) === bare(answer)));
	if (!typed.length) return {};
	const { open, settled } = questionState(records);
	const others = [...open, ...settled.filter((each) => each.at >= since)].some((each) => each.topicId === topicId && askedAt(records, each.id) <= at && sourceOfQuestion(records, each.id)?.taskId !== task);
	const beside = typed.map(({ text }) => text);
	// What the coordinator had replied to may be over already.
	return others || typed.some(({ answered }) => answered) || withConditions(answer, beside).length > MAX_ANSWER_CHARS ? { held: true } : { beside };
}

/** An answer as the task that asked gets it. */
export const passedAnswer = ({ answer, beside }: HarnessSettledQuestion): string => withConditions(answer ?? "", beside ?? []);

/** What the user themselves gave as an answer: the options they picked and their words, never the question's. */
function givenWords({ picks, items, options, answer }: HarnessSettledQuestion): string[] {
	const given = picks ? picks.flatMap((pick, at) => [...pick.options.map((option) => (items?.[at]?.options ?? options)?.[option]), pick.text]) : [answer];
	return given.filter((words): words is string => !!words);
}

/** A held answer with the conditions the coordinator chose, as the user spelt them; null when they did not write one of them since the question. */
export function clearedAnswer(records: readonly LedgerRecord[], copy: HarnessSettledQuestion, conditions: readonly string[]): string | null {
	const since = askedAt(records, copy.id);
	// Asked what they meant, they may say it anywhere: in the topic, in the chat, or as an answer to that question. The newest counts.
	const said = [
		...(copy.topicId ? typedInTopic(records, copy.topicId, since).map(({ text, at }) => ({ pieces: [text], at })) : []),
		...writtenInChat(records, since),
		...questionState(records).settled.flatMap((each) => (each.outcome === "answered" && each.id !== copy.id && each.at >= since ? [{ pieces: givenWords(each), at: each.at }] : [])),
	].sort((a, b) => b.at.localeCompare(a.at));
	const before: string[] = [];
	const after: string[] = [];
	for (const quote of conditions) {
		const found = said.find(({ pieces }) => wordsIn(pieces, quote));
		const words = found && wordsIn(found.pieces, quote);
		if (!words) return null;
		(found.at > copy.at ? after : before).push(words);
	}
	return withConditions(copy.answer ?? "", before) + (after.length ? `\n\nAFTER this answer the user wrote, and where it differs from the answer it is what counts:\n${quoted(after)}` : "");
}

/** The answer to the coordinator's question `asked` while it is held. */
export function heldAnswer(records: readonly LedgerRecord[], asked: string | undefined): HarnessSettledQuestion | undefined {
	return asked ? questionState(records).settled.find((each) => each.id === asked && each.held) : undefined;
}

/** What the coordinator asked instead of the task's own words, when it did. */
export function askedAs(records: readonly LedgerRecord[], id: string, question: string): { askedAs?: string } {
	const asked = askedRecord(records, id);
	return asked && asked.question !== question ? { askedAs: asked.question } : {};
}
