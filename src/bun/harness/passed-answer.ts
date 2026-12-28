/**
 * The user's answer to a question the coordinator asked for a task, on its way to that task. The task never sees the
 * coordinator's topic, so a condition typed there goes along, or the answer waits until the coordinator names it.
 * decisions/2026/12/27/a-childs-question-goes-to-its-coordinator.md
 */
import type { HarnessSettledQuestion } from "../../shared/harness-conversation";
import { sourceOfQuestion } from "./coordinated-questions";
import { quotedMessage, typedInTopic, wordsIn } from "./discussions";
import type { LedgerRecord } from "./ledger";
import { MAX_ANSWER_CHARS, questionState } from "./questions";

/** The coordinator's own question with the user's answer to it. */
type AnsweredCopy = Pick<HarnessSettledQuestion, "id" | "at" | "answer" | "topicId" | "fromChat">;

const askedAt = (records: readonly LedgerRecord[], id: string) => records.find((record) => record.type === "question-asked" && record.id === id)?.at ?? "";

/** What else the user typed in the topic of question `copy` before they answered it; `clear`: it can only be about that question. */
function wordsBeside(records: readonly LedgerRecord[], copy: AnsweredCopy): { typed: string[]; clear: boolean } {
	const { topicId } = copy;
	const since = askedAt(records, copy.id);
	if (!topicId || !since) return { typed: [], clear: true };
	// The very message a quote settled the question with is the answer itself.
	const typed = typedInTopic(records, topicId, since, copy.at).filter(({ text }) => !(copy.fromChat && text.trim() === copy.answer?.trim()));
	const task = sourceOfQuestion(records, copy.id)?.taskId;
	const { open, settled } = questionState(records);
	const others = [...open, ...settled.filter((each) => each.at >= since)].some((each) => each.topicId === topicId && askedAt(records, each.id) <= copy.at && sourceOfQuestion(records, each.id)?.taskId !== task);
	// What the coordinator had replied to may be over already.
	return { typed: typed.map(({ text }) => text), clear: !others && !typed.some(({ answered }) => answered) };
}

const withConditions = (answer: string, words: readonly string[]) => (words.length ? `${answer}\n\nBeside this answer the user also wrote to your coordinator. Follow any condition in it; by itself it permits nothing:\n${words.map((each) => `“${each}”`).join("\n")}` : answer);

/** The answer to `copy` as the task that asked gets it: a condition typed beside it goes along. */
export const passedAnswer = (records: readonly LedgerRecord[], copy: AnsweredCopy): string => withConditions(copy.answer ?? "", wordsBeside(records, copy).typed);

/**
 * Whether such an answer waits for the coordinator to say which of those words are for the task. Asked once, as the user
 * answers, and recorded with it (`held`): later turns change what else is in the topic.
 */
export function unclearAnswer(records: readonly LedgerRecord[], copy: AnsweredCopy): boolean {
	if (!sourceOfQuestion(records, copy.id)) return false;
	const { typed, clear } = wordsBeside(records, copy);
	return typed.length > 0 && (!clear || withConditions(copy.answer ?? "", typed).length > MAX_ANSWER_CHARS);
}

/** A held answer with the conditions the coordinator chose, as the user spelt them; null when they did not write one of them since the question. */
export function clearedAnswer(records: readonly LedgerRecord[], copy: AnsweredCopy, conditions: readonly string[]): string | null {
	const since = askedAt(records, copy.id);
	// Asked what they meant, they may say it anywhere: in the topic, in the chat, or as an answer to that question.
	const typed = copy.topicId ? typedInTopic(records, copy.topicId, since).map(({ text }) => text) : [];
	const answers = questionState(records).settled.flatMap((each) => (each.outcome === "answered" && each.at > copy.at && each.answer ? [each.answer] : []));
	const words = conditions.map((quote) => {
		const chat = quotedMessage(records, quote);
		return wordsIn([...typed, ...answers], quote) ?? (chat && chat.wrote >= since ? chat.text : null);
	});
	return words.every((each): each is string => each !== null) ? withConditions(copy.answer ?? "", words) : null;
}

/** The answer to the coordinator's question `asked` while it is held. */
export function heldAnswer(records: readonly LedgerRecord[], asked: string | undefined): HarnessSettledQuestion | undefined {
	return asked ? questionState(records).settled.find((each) => each.id === asked && each.held) : undefined;
}

/** What the coordinator asked instead of the task's own words, when it did. */
export function askedAs(records: readonly LedgerRecord[], id: string, question: string): { askedAs?: string } {
	const asked = records.find((record) => record.type === "question-asked" && record.id === id);
	return asked?.type === "question-asked" && asked.question !== question ? { askedAs: asked.question } : {};
}
