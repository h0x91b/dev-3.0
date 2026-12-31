import { splitDev3Envelopes } from "./dev3-chat-envelopes";
import type { HarnessTranscriptMessage, HarnessUserPart } from "./harness-conversation";
import { userTextWithoutMarks } from "./user-quotes";

/**
 * Text search over one dev3 Agent chat's saved history: the wire types, what of a message is searchable, and the one
 * matcher the host counts with and the view highlights with. Searchable is what a reader sees as a message; thinking,
 * tool calls and output, machine status cards and hidden prompts are not
 * (`decisions/2026/12/22/harness-chat-history-search.md`).
 */

export const MAX_HISTORY_QUERY_CHARS = 200;
export const HISTORY_SEARCH_PAGE = 50;
export const MAX_HISTORY_SEARCH_PAGE = 100;

export interface HarnessHistorySearchParams {
	projectId: string;
	taskId: string;
	/** One open search bar: its newer query replaces the older one, and never another window's. */
	view: string;
	query: string;
	/** First rank wanted; absent: the page that ends at the newest hit. */
	start?: number;
	limit?: number;
}

/** One message that matches. `rank` counts from the oldest hit, so messages added later never shift it. */
export interface HarnessHistoryHit {
	rank: number;
	/** pi's session entry id: with the response's `sessionId`, the message's address in this chat. */
	entryId: string;
	at: string;
	speaker: "you" | "agent" | "traffic";
	/** Who sent a `traffic` message: a task's ref or an external sender's label. */
	from?: string;
	/** The first match is inside text the user pasted as a chip. */
	pasted?: true;
	/** Matches in the whole message. */
	matches: number;
	before: string;
	match: string;
	after: string;
}

export type HarnessHistorySearchResult =
	| { status: "ok"; sessionId: string; total: number; start: number; hits: HarnessHistoryHit[] }
	/** A newer query from the same view replaced this one, or the view cancelled it. */
	| { status: "superseded" };

/** A piece of a message a reader sees as text. */
export interface SearchSegment {
	text: string;
	speaker: HarnessHistoryHit["speaker"];
	from?: string;
	pasted?: true;
}

/** Bounded marks: an unbounded run would rescan a long row of asterisks from each of its characters. */
const SPACE = "[*_`~]{0,3}\\s+[*_`~]{0,3}";
const escapeRegExp = (text: string) => text.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&");

/**
 * The query as a global matcher: case-insensitive in any script, composed and decomposed letters alike ("й"), any run
 * of whitespace for a space, and Markdown emphasis allowed around that space, since the stored text is the source.
 * Null when there is nothing to look for.
 */
export function historyMatcher(query: string): RegExp | null {
	const words = query.slice(0, MAX_HISTORY_QUERY_CHARS).trim();
	if (!words) return null;
	const pattern = (text: string) => text.split(/\s+/).map(escapeRegExp).join(SPACE);
	const forms = [...new Set([words.normalize("NFC"), words.normalize("NFD")])].map(pattern);
	try {
		return new RegExp(forms.join("|"), "giu");
	} catch {
		// A lone surrogate: half an emoji cut by the length limit.
		return new RegExp(forms.join("|"), "gi");
	}
}

function textSegments(text: string, speaker: SearchSegment["speaker"], from?: string): SearchSegment[] {
	return text.trim() ? [{ text, speaker, ...(from ? { from } : {}) }] : [];
}

function userSegments(part: HarnessUserPart, pastes: readonly string[]): SearchSegment[] {
	if (part.kind === "pasted") return textSegments(pastes[part.index] ?? "", "you").map((segment) => ({ ...segment, pasted: true }));
	// The user's answer; a timeout or a dismissal is dev3's own notice.
	if (part.kind === "question") return part.event === "answered" ? textSegments(userTextWithoutMarks(part.answer ?? ""), "you") : [];
	// It shows beside the reply it is about, not where it was stored.
	if (part.kind === "discussion" || part.kind === "subagent-restart" || part.kind === "subagent-waits" || part.kind === "commands-running") return [];
	if (part.kind === "command") return [part.title ?? "", part.command, part.output].flatMap((text) => textSegments(text, "traffic", part.handle));
	if (part.kind === "subagent") return textSegments(part.answer, "traffic", part.subagent.label);
	if (part.kind === "agent-message") {
		const from = part.from.kind === "task" ? part.from.ref : part.from.label;
		return [part.from.kind === "task" ? (part.from.title ?? "") : "", part.subject ?? "", part.body].flatMap((text) => textSegments(text, "traffic", from));
	}
	return splitDev3Envelopes(part.text).flatMap((segment): SearchSegment[] => {
		switch (segment.kind) {
			case "text":
				return textSegments(userTextWithoutMarks(segment.text), "you");
			case "envelope-message": {
				const from = segment.from?.kind === "task" ? segment.from.ref : segment.from?.label;
				return [segment.from?.kind === "task" ? (segment.from.title ?? "") : "", segment.subject ?? "", segment.body].flatMap((text) => textSegments(text, "traffic", from));
			}
			case "artifact-message":
				return [segment.title, segment.body].flatMap((text) => textSegments(text, "you"));
			case "reviews":
				return segment.reviews.flatMap((review) => [review.comment ?? "", ...review.replies.map((reply) => reply.body)]).flatMap((text) => textSegments(text, "you"));
			// Machine status, repeated with every delivery: a board's titles would bury every real hit.
			default:
				return [];
		}
	});
}

const ASK_USER = "ask_user";

/** What of a transcript message search reads; `pastes` are its pasted texts, which never travel with it. */
export function searchSegments(message: HarnessTranscriptMessage, pastes: readonly string[] = []): SearchSegment[] {
	if (message.role === "user") return (message.parts ?? [{ kind: "text" as const, text: message.text }]).flatMap((part) => userSegments(part, pastes));
	if (message.role !== "assistant") return [];
	return message.blocks.flatMap((block): SearchSegment[] => {
		if (block.kind === "text") return textSegments(block.text, "agent");
		// The agent's question and its options are shown as a card of their own, not as tool output.
		if (block.kind !== "tool" || block.name !== ASK_USER) return [];
		const { question, options, items } = block.args;
		const list = (value: unknown): unknown[] => (Array.isArray(value) ? value : []);
		const sheet = list(items).flatMap((item) => (item && typeof item === "object" ? [(item as { question?: unknown }).question, ...list((item as { options?: unknown }).options)] : []));
		return [question, ...list(options), ...sheet].flatMap((text) => (typeof text === "string" ? textSegments(text, "agent") : []));
	});
}

const BEFORE_CHARS = 48;
const AFTER_CHARS = 160;
const oneLine = (text: string) => text.replace(/\s+/g, " ");
/** A cut never leaves half a surrogate pair at its edge. */
const clipStart = (text: string, chars: number) => (text.length <= chars ? text : `…${text.slice(-chars).replace(/^[\uDC00-\uDFFF]/, "")}`);
const clipEnd = (text: string, chars: number) => (text.length <= chars ? text : `${text.slice(0, chars).replace(/[\uD800-\uDBFF]$/, "")}…`);

/** The first match of `segment` at `index`, with the words around it on one line. */
export function historySnippet(text: string, index: number, length: number): Pick<HarnessHistoryHit, "before" | "match" | "after"> {
	// Sliced before the whitespace is folded: a megabyte paste is never copied for a two-line snippet.
	const before = oneLine(text.slice(Math.max(0, index - BEFORE_CHARS * 4), index));
	const after = oneLine(text.slice(index + length, index + length + AFTER_CHARS * 4));
	return {
		before: clipStart(before, BEFORE_CHARS).trimStart(),
		match: clipEnd(oneLine(text.slice(index, index + length)), MAX_HISTORY_QUERY_CHARS),
		after: clipEnd(after, AFTER_CHARS).trimEnd(),
	};
}
