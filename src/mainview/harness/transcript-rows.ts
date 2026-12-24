import { IMAGE_GEN_TOOL } from "../../shared/image-gen";
import { type HarnessBlock, type HarnessQuestion, type HarnessSettledQuestion, type HarnessToolResult, SUBAGENT_TOOL, type HarnessTranscriptMessage, type HarnessUserPart } from "../../shared/harness-conversation";
import { DISCUSSION_TOOL } from "../../shared/harness-discussions";
import { storedItemScope } from "./item-tabs";

export const ASK_USER_TOOL = "ask_user";

/** What an `ask_user` call asked, read from its arguments; null when they are not a question. An older dev3's has its call's id. */
export function askedQuestion(block: { id: string; name: string; args: Record<string, unknown>; result?: HarnessToolResult }): HarnessQuestion | null {
	if (block.name !== ASK_USER_TOOL || typeof block.args.question !== "string" || !block.args.question.trim()) return null;
	const options = Array.isArray(block.args.options) ? block.args.options.filter((option): option is string => typeof option === "string" && option.trim() !== "") : [];
	return { id: block.result?.questionId ?? block.id, toolCallId: block.id, question: block.args.question.trim(), options: options.map((option) => option.trim()) };
}

type AssistantMessage = Extract<HarnessTranscriptMessage, { role: "assistant" }>;

const stepTool = (block: HarnessBlock) => block.kind === "tool" && block.name !== SUBAGENT_TOOL && block.name !== ASK_USER_TOOL && block.name !== DISCUSSION_TOOL && block.name !== IMAGE_GEN_TOOL && !block.result?.offerId;
const plainReply = (message: HarnessTranscriptMessage | undefined): message is AssistantMessage => message?.role === "assistant" && !message.error && !message.stopped;
// A thinking block ends a step, as everywhere: a reasoning model that thinks every round keeps one step per round.
const toolOnly = (message: AssistantMessage) => message.blocks.some(stepTool) && message.blocks.every((block) => stepTool(block) || (block.kind === "text" && !block.text));
const endsInStep = (message: AssistantMessage) => {
	const last = [...message.blocks].reverse().find((block) => block.kind !== "text" || block.text);
	return last !== undefined && stepTool(last);
};

/** One tool step spread over several messages: each block keeps its message's item scope, and each message is one parallel batch. */
export interface MergedStep {
	blocks: HarnessBlock[];
	scopes: string[];
	batches: number[];
	last: number;
}

/**
 * Messages of tool calls alone that follow a message ending in tool calls join its step (review 2723 W3): pi
 * stores each round of calls as its own message, and mockup C shows the run as one "N tool calls" group. Keyed
 * by the leading message; a fold, a model change, a dropped reply or anything said in between starts a new row.
 */
export function mergedToolSteps(messages: readonly HarnessTranscriptMessage[], folded: ReadonlySet<number>, dividers: { has: (index: number) => boolean }): ReadonlyMap<number, MergedStep> {
	const runs = new Map<number, MergedStep>();
	let lead = -1;
	messages.forEach((message, index) => {
		const prev = messages[index - 1];
		const joins =
			lead >= 0 && plainReply(message) && plainReply(prev) && toolOnly(message) && endsInStep(prev)
			&& !folded.has(index) && !folded.has(index - 1) && !dividers.has(index) && !!prev.dropped === !!message.dropped;
		if (!joins) {
			lead = index;
			return;
		}
		let run = runs.get(lead);
		if (!run) {
			const head = messages[lead] as AssistantMessage;
			run = { blocks: [...head.blocks], scopes: head.blocks.map(() => storedItemScope(head.id)), batches: head.blocks.map(() => 0), last: lead };
			runs.set(lead, run);
		}
		const batch = (run.batches[run.batches.length - 1] ?? 0) + 1;
		for (const block of message.blocks) {
			run.blocks.push(block);
			run.scopes.push(storedItemScope(message.id));
			run.batches.push(batch);
		}
		run.last = index;
	});
	return runs;
}

/** The user's message that answered a question: the next message after it, when it is the user's own text alone. */
function answerText(message: HarnessTranscriptMessage | undefined): string | null {
	if (message?.role !== "user") return null;
	// A message with images keeps its own row: the question's card has no room for them.
	if (message.images?.length || message.parts?.some((part) => part.kind !== "text")) return null;
	return message.text;
}

/** The questions a message asked, by id; one that failed or never ran asked nothing. */
function askedIds(message: HarnessTranscriptMessage | undefined, kind: "old" | "all"): string[] {
	if (message?.role !== "assistant") return [];
	return message.blocks.flatMap((block) => {
		if (block.kind !== "tool" || block.result?.isError || (kind === "old" && block.result?.questionId)) return [];
		const question = askedQuestion(block);
		return question ? [question.id] : [];
	});
}

/** The question an older dev3's turn ended on: its call named no id, and the next message answered it. */
const oldQuestionId = (message: HarnessTranscriptMessage | undefined): string | null => askedIds(message, "old").pop() ?? null;

/** The message that answered the older question asked at `asked`: the one dev3 marked so, else the next, unless sent beside it. */
function answerIndex(messages: readonly HarnessTranscriptMessage[], asked: number): number {
	const id = oldQuestionId(messages[asked]);
	for (let index = asked + 1; index < messages.length; index++) {
		const message = messages[index];
		if (message.role === "user" && message.question?.kind === "answer" && message.question.toolCallId === id) return index;
	}
	const next = messages[asked + 1];
	return next?.role === "user" && next.question?.kind !== "aside" ? asked + 1 : -1;
}

/** Whether a message only brings answers to questions `asking` asked: right under them, their records already say it. */
function onlyAnswers(parts: readonly HarnessUserPart[] | undefined, asking: HarnessTranscriptMessage | undefined, settled: ReadonlyMap<string, HarnessSettledQuestion>): boolean {
	if (!parts?.length) return false;
	const asked = askedIds(asking, "all");
	return parts.every((part) => part.kind === "question" && part.event === "answered" && asked.includes(part.id) && settled.get(part.id)?.outcome === "answered");
}

/**
 * Which messages show inside a question's record instead of a row of their own: an answer right under its question,
 * and, for a question an older dev3 asked (its turn ended on it), the user's next text, unless dev3 sent that beside
 * it. A question the host has on record as open or settled never takes a message that is not its answer.
 */
export function questionAnswers(
	messages: readonly HarnessTranscriptMessage[],
	livePrompt: { text: string; parts?: HarnessUserPart[]; images?: number; at?: string } | null,
	settled: ReadonlyMap<string, HarnessSettledQuestion> = NO_SETTLED,
	open: ReadonlySet<string> = NO_OPEN,
): {
	/** An older question's answer, by the index of the message that asked it. */
	answers: Map<number, { text: string; at: string | null }>;
	/** The stored message shown inside a question's record, by the index of the message that asked it. */
	answeredBy: Map<number, string>;
	folded: Set<number>;
	liveFolded: boolean;
} {
	const answers = new Map<number, { text: string; at: string | null }>();
	const answeredBy = new Map<number, string>();
	const folded = new Set<number>();
	const unrecorded = (message: HarnessTranscriptMessage | undefined) => {
		const id = oldQuestionId(message);
		return id !== null && !settled.has(id) && !open.has(id);
	};
	const last = messages.length - 1;
	for (let index = 0; index < last; index++) {
		const next = messages[index + 1];
		if (next.role === "user" && !next.images && onlyAnswers(next.parts, messages[index], settled)) {
			answeredBy.set(index, next.id);
			folded.add(index + 1);
			continue;
		}
		if (!unrecorded(messages[index])) continue;
		const at = answerIndex(messages, index);
		const answer = at < 0 ? null : answerText(messages[at]);
		if (answer === null) continue;
		answers.set(index, { text: answer, at: messages[at].at || null });
		answeredBy.set(index, messages[at].id);
		folded.add(at);
	}
	return { answers, answeredBy, folded, liveFolded: livePrompt !== null && !livePrompt.images && onlyAnswers(livePrompt.parts, messages[last], settled) };
}

export const NO_SETTLED: ReadonlyMap<string, HarnessSettledQuestion> = new Map();
export const NO_OPEN: ReadonlySet<string> = new Set();

/** No message is folded into a question card: every one counts as a row of its own. */
export const NO_FOLDED: ReadonlySet<number> = new Set();
