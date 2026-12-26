import { IMAGE_GEN_TOOL } from "../../shared/image-gen";
import { type HarnessBlock, type HarnessQuestion, type HarnessSettledQuestion, type HarnessToolResult, type HarnessTranscriptMessage, type HarnessUserPart } from "../../shared/harness-conversation";
import { DISCUSSION_TOOL } from "../../shared/harness-discussions";
import { storedItemScope } from "./item-tabs";
import type { HarnessLiveBlock } from "./useHarnessConversation";

export const ASK_USER_TOOL = "ask_user";

/** What an `ask_user` call asked, read from its arguments; null when they are not a question. An older dev3's has its call's id. */
export function askedQuestion(block: { id: string; name: string; args: Record<string, unknown>; result?: HarnessToolResult }): HarnessQuestion | null {
	if (block.name !== ASK_USER_TOOL || typeof block.args.question !== "string" || !block.args.question.trim()) return null;
	const options = Array.isArray(block.args.options) ? block.args.options.filter((option): option is string => typeof option === "string" && option.trim() !== "") : [];
	return { id: block.result?.questionId ?? block.id, toolCallId: block.id, question: block.args.question.trim(), options: options.map((option) => option.trim()) };
}

type AssistantMessage = Extract<HarnessTranscriptMessage, { role: "assistant" }>;

const stepTool = (block: HarnessBlock | HarnessLiveBlock) => block.kind === "tool" && block.name !== ASK_USER_TOOL && block.name !== DISCUSSION_TOOL && block.name !== IMAGE_GEN_TOOL && !("result" in block && block.result?.offerId);
const blank = (block: { kind: string; text?: string }) => block.kind === "text" && !block.text;
const isWork = (block: HarnessBlock | HarnessLiveBlock) => block.kind === "thinking" || stepTool(block);
const plainReply = (message: HarnessTranscriptMessage | undefined): message is AssistantMessage => message?.role === "assistant" && !message.error && !message.stopped;
const workOnly = (message: AssistantMessage) => message.blocks.some(isWork) && message.blocks.every((block) => isWork(block) || blank(block));
/** Whether a reply ends in work, so that what the agent does next goes on in the same run. */
export const endsInWork = (blocks: readonly HarnessBlock[]): boolean => {
	const last = [...blocks].reverse().find((block) => !blank(block));
	return last !== undefined && isWork(last);
};
/** How many of a reply's first blocks are work: they are part of the run that led to its words. */
export const leadingWork = (blocks: readonly (HarnessBlock | HarnessLiveBlock)[]): number => {
	const words = blocks.findIndex((block) => !isWork(block) && !blank(block));
	const end = words < 0 ? blocks.length : words;
	return blocks.slice(0, end).some(isWork) ? end : 0;
};

/** One run of work spread over several messages: each block keeps its message's item scope, and each message is one batch. */
export interface MergedRun {
	blocks: HarnessBlock[];
	scopes: string[];
	batches: number[];
	last: number;
}

export interface MergedRuns {
	/** By the leading message. */
	runs: ReadonlyMap<number, MergedRun>;
	/** By message whose first blocks show at the end of the run before it: the blocks left for its own row. */
	rest: ReadonlyMap<number, HarnessBlock[]>;
}

/**
 * Everything the agent thought and did between two things it said is one run (`decisions/2026/12/26/agent-runs-as-a-story.md`):
 * pi stores each round as its own message. Keyed by the leading message; a question, a model change, a dropped reply
 * or anything said in between starts a new row. An answer keeps its row, only what it did before its first word joins the run.
 */
export function mergedRuns(messages: readonly HarnessTranscriptMessage[], folded: ReadonlySet<number>, dividers: { has: (index: number) => boolean }): MergedRuns {
	const runs = new Map<number, MergedRun>();
	const rest = new Map<number, HarnessBlock[]>();
	let lead = -1;
	messages.forEach((message, index) => {
		const prev = messages[index - 1];
		const follows = lead >= 0 && plainReply(message) && plainReply(prev) && endsInWork(prev.blocks) && !folded.has(index) && !folded.has(index - 1) && !dividers.has(index) && !!prev.dropped === !!message.dropped;
		const whole = follows && workOnly(message);
		const count = whole ? message.blocks.length : follows ? leadingWork(message.blocks) : 0;
		if (count > 0) {
			let run = runs.get(lead);
			if (!run) {
				const head = messages[lead] as AssistantMessage;
				const blocks = rest.get(lead) ?? head.blocks;
				run = { blocks: [...blocks], scopes: blocks.map(() => storedItemScope(head.id)), batches: blocks.map(() => 0), last: lead };
				runs.set(lead, run);
			}
			const batch = (run.batches[run.batches.length - 1] ?? 0) + 1;
			for (const block of (message as AssistantMessage).blocks.slice(0, count)) {
				run.blocks.push(block);
				run.scopes.push(storedItemScope(message.id));
				run.batches.push(batch);
			}
			if (whole) run.last = index;
			else rest.set(index, (message as AssistantMessage).blocks.slice(count));
		}
		if (!whole) lead = index;
	});
	return { runs, rest };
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
