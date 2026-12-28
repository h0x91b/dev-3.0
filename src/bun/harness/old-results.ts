/**
 * Old, large tool results leave the context when the provider's cache is dead anyway: one line stands in for each and
 * says how to read the original back. Written as pi context edits before a turn's first request, so every later request,
 * a retry and a restart send the same bytes. See decisions/2026/12/28/old-results-leave-with-a-dead-cache.md.
 */
import type { ContextEditDraft, ContextProjectedEntry } from "./context-edit";
import { type CountedMessage, type CountModel, messageParts, sumOf, textTokens } from "./context-tokens";

const LEAD = "[dev3 took this old result out of your context: ";
export const MIN_OLD_RESULT_TOKENS = 2_000;
/** Turns that began after the result, the one about to run not counted. */
export const MIN_OLD_RESULT_TURNS = 3;

const MAX_LABEL = 80;

/** What a file or a command says, which can be had again. Any other tool may hold the user's words, a letter or a memo. */
const REPEATABLE_TOOLS: ReadonlySet<string> = new Set(["read", "bash", "grep", "find", "ls"]);
/** dev3's own command prints other agents' letters, notes and memos. */
const DEV3_COMMAND = /(?:^|[\s;&|("'`/])dev3\s/;

interface Call {
	type?: string;
	id?: unknown;
	name?: string;
	arguments?: Record<string, unknown>;
}

export const isOldResultStub = (content: unknown): boolean => {
	const text = typeof content === "string" ? content : Array.isArray(content) ? (content[0] as { text?: unknown } | undefined)?.text : undefined;
	return typeof text === "string" && text.startsWith(LEAD);
};

/** What it was, in short: the call itself stays whole right above. */
function labelOf({ name, arguments: args }: Call): string {
	const about = String(args?.command ?? args?.path ?? args?.pattern ?? "").replace(/\s+/g, " ").trim();
	return about ? `${name} ${about.length > MAX_LABEL ? `${about.slice(0, MAX_LABEL - 1)}…` : about}` : String(name);
}

const size = (tokens: number) => (tokens < 10_000 ? `${(tokens / 1_000).toFixed(1)}k` : `${Math.round(tokens / 1_000)}k`);

/** The edits that take them out, oldest first. `kept`: entries that hold a skill's text. */
export function planOldResults(entries: readonly ContextProjectedEntry[], model: CountModel, kept: ReadonlySet<string> = new Set()): ContextEditDraft[] {
	const edited = new Set(entries.flatMap(({ sourceEntry }) => (sourceEntry.type === "context_edit" && sourceEntry.targetId ? [sourceEntry.targetId] : [])));
	const calls = new Map<string, Call>();
	for (const { sourceEntry } of entries) {
		const content = sourceEntry.message?.role === "assistant" ? sourceEntry.message.content : null;
		if (Array.isArray(content)) for (const block of content as Call[]) if (block?.type === "toolCall") calls.set(String(block.id), block);
	}
	const drafts: ContextEditDraft[] = [];
	let turns = 0;
	for (let index = entries.length - 1; index >= 0; index--) {
		const { sourceEntry: source, messages } = entries[index];
		const { message } = source;
		if (source.type !== "message" || messages.length === 0) continue;
		if (message?.role === "user") turns++;
		if (turns <= MIN_OLD_RESULT_TURNS || message?.role !== "toolResult" || edited.has(source.id) || kept.has(source.id)) continue;
		const call = calls.get(String(message.toolCallId));
		if (!call || !REPEATABLE_TOOLS.has(call.name ?? "") || DEV3_COMMAND.test(String(call.arguments?.command ?? ""))) continue;
		if (!Array.isArray(message.content) || message.content.some((block: { type?: string }) => block?.type !== "text")) continue;
		const tokens = sumOf(messageParts(message as CountedMessage, model));
		if (tokens < MIN_OLD_RESULT_TOKENS) continue;
		const content = `${LEAD}${labelOf(call)} · ~${size(tokens)} tokens · ${source.timestamp?.slice(0, 16).replace("T", " ") ?? "undated"} UTC. The original, word for word: context_read ${source.id}]`;
		if (textTokens(content, model.family) < tokens) drafts.push({ type: "context_edit", targetId: source.id, replacement: { content } });
	}
	return drafts.reverse();
}
