/**
 * A compaction whose summary request would itself be too large: the history goes to the summarizer in parts, each one
 * updating the summary so far (pi's own update prompt). Without it a chat past the provider's real limit is stuck,
 * since the request that should shrink it is refused as well.
 */
import type { SessionBeforeCompactEvent } from "@earendil-works/pi-coding-agent";
import { MIN_RESERVE_TOKENS } from "../../shared/harness-context-limits";
import type { PiModule } from "./turn";

type Preparation = SessionBeforeCompactEvent["preparation"];
type Message = Preparation["messagesToSummarize"][number];
type Model = Parameters<PiModule["compact"]>[1];
type Result = Awaited<ReturnType<PiModule["compact"]>>;
type Session = Awaited<ReturnType<PiModule["createAgentSession"]>>["session"];

/** The most one part holds: under every window the ChatGPT backend suggests, with room for the estimate to be wrong. */
export const MAX_PART_TOKENS = 200_000;
/** Halvings after a part is refused as too large: 200k, 100k, 50k. */
const MAX_HALVINGS = 2;
/** What a summary request holds besides the conversation and the summary so far: pi's prompts. */
const PROMPT_TOKENS = 4_000;

/** Counted in UTF-8 bytes: text outside ASCII takes more tokens a character, and a part must not turn out too large. */
const BYTES_PER_TOKEN = 3.5;
const tokensOf = (text: string) => Math.ceil(Buffer.byteLength(text) / BYTES_PER_TOKEN);

/** Messages as pi's summary request carries them: tool output cut short, thinking left out. */
const serialized = (pi: PiModule, messages: Message[]) => pi.serializeConversation(pi.convertToLlm(messages));

/** The most a single summary request to `model` may hold. */
function requestLimit(model: Pick<Model, "contextWindow">): number {
	const room = Math.floor((model.contextWindow - Math.min(MIN_RESERVE_TOKENS, model.contextWindow / 4)) / 1.15);
	return Math.min(MAX_PART_TOKENS, Math.max(1, room));
}

/**
 * Whether pi's own summary request is too large. A window the provider may not honour counts as {@link MAX_PART_TOKENS};
 * a model the chat switched to only where the request cannot fit its window.
 */
export function summaryTooLarge(pi: PiModule, preparation: Preparation, model: Pick<Model, "contextWindow">, mayExceed: boolean): boolean {
	const requests = [[...preparation.messagesToSummarize], [...preparation.turnPrefixMessages]];
	const size = Math.max(...requests.map((messages) => tokensOf(serialized(pi, messages)))) + tokensOf(preparation.previousSummary ?? "") + PROMPT_TOKENS;
	return size > (mayExceed ? requestLimit(model) : model.contextWindow - Math.min(MIN_RESERVE_TOKENS, model.contextWindow / 4));
}

type Projected = ReturnType<PiModule["buildSessionProjection"]>["entries"][number];
const shown = (entry: Projected) => (entry.sourceEntry.type === "compaction" ? [] : entry.messages.filter((message) => message.role !== "system"));
const has = (entry: Projected, role: "user" | "assistant") => entry.sourceEntry.type === "message" && entry.messages.some((message) => message.role === role);

/**
 * Where the kept part really starts, or null when that leaves nothing to summarize. pi keeps its newest ~20k tokens
 * whole, so one oversized older message can stay for good: the cut moves up until the rest fits the window. It never
 * passes a user message nobody answered yet; with `keepUnanswered` it moves back to one pi would have summarized
 * (after a refusal pi does that to a long prompt, and the model would then answer a summary of it).
 */
export function fitCut(pi: PiModule, preparation: Preparation, branch: SessionBeforeCompactEvent["branchEntries"], contextWindow: number, keepUnanswered: boolean): Preparation | null {
	const entries = pi.buildSessionProjection(branch).entries;
	const from = entries.findIndex((entry) => entry.sourceEntry.id === preparation.firstKeptEntryId);
	if (from < 0 || contextWindow <= 0) return preparation;
	const room = (contextWindow - Math.min(MIN_RESERVE_TOKENS, contextWindow / 4)) * 0.9;
	const size = (start: number) => entries.slice(start).reduce((sum, entry) => sum + shown(entry).reduce((each, message) => each + pi.estimateTokens(message), 0), 0);
	const newestUser = entries.map((entry) => has(entry, "user")).lastIndexOf(true);
	const answered = entries.slice(newestUser + 1).some((entry) => entry.messages.some((message) => message.role === "assistant" && message.stopReason !== "error"));
	const furthest = answered || newestUser < 0 ? entries.length - 1 : newestUser;
	let start = keepUnanswered ? Math.min(from, furthest) : from;
	while (start < furthest && size(start) > room) {
		const next = entries.findIndex((entry, index) => index > start && index <= furthest && (has(entry, "user") || has(entry, "assistant")));
		if (next < 0) break;
		start = next;
	}
	if (start === from) return preparation;
	const previous = entries.findIndex((entry) => entry.sourceEntry.type === "compaction" && entry.messages.length > 0);
	const messagesToSummarize = entries.slice(previous + 1, start).flatMap(shown);
	if (messagesToSummarize.length === 0) return null;
	return { ...preparation, firstKeptEntryId: entries[start].sourceEntry.id, messagesToSummarize, turnPrefixMessages: [], isSplitTurn: false };
}

/** Text in pieces of at most `limit` tokens, never splitting a character. */
export function pieces(text: string, limit: number): string[] {
	const bytes = Buffer.from(text);
	const most = Math.max(4, Math.floor(limit * BYTES_PER_TOKEN));
	const out: string[] = [];
	for (let start = 0; start < bytes.length; ) {
		let end = Math.min(bytes.length, start + most);
		while (end < bytes.length && (bytes[end] & 0xc0) === 0x80) end--;
		out.push(bytes.subarray(start, end).toString("utf8"));
		start = end;
	}
	return out;
}

/** A message too large for one part, as several messages of its author; none of its text is left out. */
function cut(pi: PiModule, message: Message, limit: number): Message[] {
	const text = serialized(pi, [message]);
	if (tokensOf(text) <= limit) return [message];
	const role = message.role === "assistant" ? "assistant" : "user";
	const body = text.replace(role === "assistant" ? /^\[Assistant\]: / : /^\[User\]: /, "");
	return pieces(body, limit - 50).map((piece) => ({ ...(role === "assistant" ? message : {}), role, content: [{ type: "text", text: piece }], timestamp: message.timestamp }) as Message);
}

/** The messages in order, grouped so each group serializes to at most `limit` tokens. */
export function parts(pi: PiModule, messages: readonly Message[], limit: number): Message[][] {
	const out: Message[][] = [];
	let size = 0;
	for (const message of messages.flatMap((each) => cut(pi, each, limit))) {
		const tokens = tokensOf(serialized(pi, [message])) + 1;
		if (out.length === 0 || size + tokens > limit) {
			out.push([]);
			size = 0;
		}
		out[out.length - 1].push(message);
		size += tokens;
	}
	return out;
}

export interface PartOptions {
	signal: AbortSignal;
	customInstructions: string | undefined;
	thinkingLevel: Session["thinkingLevel"];
	stream: Session["agent"]["streamFunction"];
}

/** One pass over all parts with `model`; "too-large" when the provider refused a part for its size. */
async function onePass(pi: PiModule, preparation: Preparation, model: Model, limit: number, options: PartOptions): Promise<Result | "too-large" | null> {
	const { signal, customInstructions, thinkingLevel, stream } = options;
	let summary = preparation.previousSummary;
	let usage: Result["usage"];
	let tooLarge = false;
	const messages = [...preparation.messagesToSummarize, ...preparation.turnPrefixMessages];
	// The summary so far rides in every request, so a part leaves it room.
	const all = parts(pi, messages, Math.max(1_000, limit - PROMPT_TOKENS - tokensOf(summary ?? "")));
	try {
		for (const [index, part] of all.entries()) {
			signal.throwIfAborted();
			const last = index === all.length - 1;
			// pi appends the file lists to a summary: only the last one gets them.
			const files = last ? {} : { fileOps: { read: new Set<string>(), written: new Set<string>(), edited: new Set<string>() } };
			const result = await pi.compact(
				{ ...preparation, ...files, messagesToSummarize: part, turnPrefixMessages: [], isSplitTurn: false, previousSummary: summary },
				model, undefined, undefined, customInstructions, signal, thinkingLevel,
				async (each, context, streamOptions) => {
					signal.throwIfAborted();
					const answer = await stream(each, context, { ...streamOptions, maxRetries: 0 });
					const response = await answer.result();
					tooLarge = pi.isContextOverflow(response);
					if (response.stopReason !== "stop" || !response.content.some((block) => block.type === "text" && block.text.trim())) throw new Error("Incomplete summary");
					return answer;
				},
			);
			usage = usage && result.usage ? pi.combineUsage(usage, result.usage) : (result.usage ?? usage);
			if (last) return { ...result, usage, details: { ...(result.details as object), dev3Parts: all.length, dev3PartsModel: model.id } };
			summary = result.summary;
		}
	} catch {
		if (!signal.aborted && tooLarge) return "too-large";
	}
	return null;
}

/**
 * The compaction, summarized in parts by the first of `models` that manages it, or null. Bounded: each request is made
 * once, smaller parts are tried only after a refusal for size, and any other failure moves on to the next model.
 */
export async function summarizeInParts(pi: PiModule, preparation: Preparation, models: readonly Model[], options: PartOptions): Promise<Result | null> {
	for (const model of models) {
		for (let halved = 0; halved <= MAX_HALVINGS && !options.signal.aborted; halved++) {
			const result = await onePass(pi, preparation, model, requestLimit(model) >> halved, options);
			if (result !== "too-large") {
				if (result) return result;
				break;
			}
		}
	}
	return null;
}
