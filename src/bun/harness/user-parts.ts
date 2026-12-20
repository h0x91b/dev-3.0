/**
 * Who said what in a user-role turn (review 2575 B1), and which of it the user pasted (A2). A turn dev3 drained from
 * the inbox is the recorded messages joined by `INBOX_SEPARATOR`; a turn the user sent with pasted text is the pieces
 * `composePrompt` built. Each piece is checked against its recorded length and hash, and only a piece that matches
 * gets its recorded sender or becomes a chip. Nothing is parsed out of the text, so a body that imitates an envelope
 * or a paste's header, the user's own words and the task's description can never become a card or a chip.
 */
import { type HarnessBlockFold, type HarnessTranscriptMessage, type HarnessUserPart, PROMPT_SEPARATOR, pastedLineCount } from "../../shared/harness-conversation";
import { INBOX_SEPARATOR, type InboxLogRecord, inboxTextHash } from "./inbox";
import type { LedgerRecord, PromptPiece } from "./ledger";
import { pastedBody } from "./prompt-pastes";

/** pi's timestamps and the ledger's come from the same clock, a few milliseconds apart at most. */
const CLOCK_SLACK_MS = 1_000;

/** The substrings of `text` when it is exactly these recorded pieces joined by `separator`; null when any differs. */
function splitPieces(text: string, pieces: readonly { chars: number; sha256: string }[], separator: string): string[] | null {
	// Cheap first: most stored prompts are not this turn's, and their length already says so.
	const length = pieces.reduce((sum, piece) => sum + piece.chars, 0) + separator.length * Math.max(0, pieces.length - 1);
	if (pieces.length === 0 || length !== text.length) return null;
	const texts: string[] = [];
	let at = 0;
	for (const [index, record] of pieces.entries()) {
		if (index > 0) {
			if (text.slice(at, at + separator.length) !== separator) return null;
			at += separator.length;
		}
		const piece = text.slice(at, at + record.chars);
		if (piece.length !== record.chars || inboxTextHash(piece) !== record.sha256) return null;
		texts.push(piece);
		at += record.chars;
	}
	return texts;
}

/** The pieces of `text` when it is exactly these recorded messages, in order; null when any piece differs. */
export function splitRecordedPrompt(text: string, records: readonly InboxLogRecord[]): HarnessUserPart[] | null {
	const pieces = splitPieces(text, records, INBOX_SEPARATOR);
	return pieces && pieces.map((piece, index) => records[index].origin ?? { kind: "text", text: piece });
}

/** A prompt dev3 built from typed and pasted text, split back: the typed text, and each paste as a chip and its text. */
export function splitComposedPrompt(text: string, pieces: readonly PromptPiece[]): { typed: string; parts: HarnessUserPart[]; pastes: string[] } | null {
	if (!pieces.every((piece) => piece.kind === "text" || piece.kind === "pasted")) return null;
	const texts = splitPieces(text, pieces, PROMPT_SEPARATOR);
	if (!texts) return null;
	let typed = "";
	const parts: HarnessUserPart[] = [];
	const pastes: string[] = [];
	texts.forEach((piece, index) => {
		if (pieces[index].kind === "text") {
			typed = piece;
			parts.push({ kind: "text", text: piece });
			return;
		}
		const body = pastedBody(piece);
		parts.push({ kind: "pasted", index: pastes.length, lines: pastedLineCount(body), chars: body.length });
		pastes.push(body);
	});
	return { typed, parts, pastes };
}

/**
 * The folds, each naming the pasted chip it is exactly, by the recorded pieces' offsets: never by parsing the text.
 * A `/skill:` message's `at` counts the expanded text, so no piece matches: its marker says "a code block" instead.
 */
export function pastedFolds(folds: readonly HarnessBlockFold[], pieces: readonly PromptPiece[]): HarnessBlockFold[] {
	const spans = new Map<string, number>();
	let at = 0;
	let paste = 0;
	pieces.forEach((piece, index) => {
		if (index > 0) at += PROMPT_SEPARATOR.length;
		if (piece.kind === "pasted") spans.set(`${at}:${at + piece.chars}`, paste++);
		at += piece.chars;
	});
	return folds.map((fold) => {
		const index = fold.at ? spans.get(`${fold.at[0]}:${fold.at[1]}`) : undefined;
		return index === undefined ? fold : { ...fold, paste: index };
	});
}

/** The parts the view shows for a batch it is about to send: each recorded sender, or the text as is. */
export function batchParts(batch: readonly { id: string; text: string }[], log: ReadonlyMap<string, InboxLogRecord>): HarnessUserPart[] {
	return batch.map((message) => log.get(message.id)?.origin ?? { kind: "text", text: message.text.trim() });
}

type UserMessage = Extract<HarnessTranscriptMessage, { role: "user" }>;

/** A recorded turn and what its stored prompt becomes when it matches; null when it does not. */
interface RecordedTurn {
	from: number;
	to: number;
	split: (message: UserMessage) => UserMessage | null;
	pastes?: PromptPiece[];
}

function recordedTurns(ledger: readonly LedgerRecord[], log: ReadonlyMap<string, InboxLogRecord>): RecordedTurn[] {
	const ends = new Map<string, Extract<LedgerRecord, { type: "run-end" }>>();
	for (const record of ledger) if (record.type === "run-end") ends.set(record.runId, record);
	const turns: RecordedTurn[] = [];
	for (const record of ledger) {
		if (record.type !== "run-start") continue;
		const end = ends.get(record.runId);
		const window = { from: Date.parse(record.at), to: end ? Date.parse(end.at) : Number.NaN };
		if (record.inbox?.length) {
			const recorded = record.inbox.map((id) => log.get(id));
			if (!recorded.every((entry): entry is InboxLogRecord => entry !== undefined)) continue;
			turns.push({ ...window, split: (message) => {
				const parts = splitRecordedPrompt(message.text, recorded);
				return parts && { ...message, parts };
			} });
		} else if (Array.isArray(record.prompt) && record.prompt.length) {
			const pieces = record.prompt;
			// The wire carries the typed text only: each paste's text is read on demand (`pastedTextOf`).
			turns.push({ ...window, pastes: pieces, split: (message) => {
				const split = splitComposedPrompt(message.text, pieces);
				return split && { ...message, text: split.typed, parts: split.parts, ...(message.folds ? { folds: pastedFolds(message.folds, pieces) } : {}) };
			} });
		}
	}
	return turns;
}

/** pi stores the prompt while its run holds the lock: the same words typed in another run are not this one. */
function inWindow(at: number, turn: RecordedTurn): boolean {
	return !(at < turn.from - CLOCK_SLACK_MS || at > turn.to + CLOCK_SLACK_MS);
}

/**
 * Gives each stored user message the parts of the recorded turn that sent it. Turns are matched in order, each at
 * most once; a message that matches none (a plain send, a turn whose records are gone) keeps only its text.
 */
export function withUserParts(
	messages: HarnessTranscriptMessage[],
	ledger: readonly LedgerRecord[],
	log: ReadonlyMap<string, InboxLogRecord>,
): HarnessTranscriptMessage[] {
	const turns = recordedTurns(ledger, log);
	if (turns.length === 0) return messages;
	let next = 0;
	return messages.map((message) => {
		if (message.role !== "user") return message;
		const at = Date.parse(message.at);
		for (let index = next; index < turns.length; index++) {
			if (!inWindow(at, turns[index])) continue;
			const split = turns[index].split(message);
			if (!split) continue;
			next = index + 1;
			return split;
		}
		return message;
	});
}

/** The text of paste `index` on a stored message, as `pi` stored it; null when no recorded turn matches it. */
export function pastedTextOf(message: { text: string; at: string }, ledger: readonly LedgerRecord[], index: number): string | null {
	const at = Date.parse(message.at);
	for (const turn of recordedTurns(ledger, new Map())) {
		if (!turn.pastes || !inWindow(at, turn)) continue;
		const split = splitComposedPrompt(message.text, turn.pastes);
		if (split) return split.pastes[index] ?? null;
	}
	return null;
}
