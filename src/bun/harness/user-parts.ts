/**
 * Who said what in a user-role turn (review 2575 B1), and which of it the user pasted (A2). A turn dev3 drained from
 * the inbox is the recorded messages joined by `INBOX_SEPARATOR`; a turn the user sent with pasted text is the pieces
 * `composePrompt` built. Each piece is checked against its recorded length and hash, and only a piece that matches
 * gets its recorded sender or becomes a chip. Nothing is parsed out of the text, so a body that imitates an envelope
 * or a paste's header, the user's own words and the task's description can never become a card or a chip.
 */
import { type HarnessBlockFold, type HarnessTranscriptMessage, type HarnessUserPart, PROMPT_SEPARATOR, pastedLineCount } from "../../shared/harness-conversation";
import { DISCUSSION_TOOL, removedDiscussionPart } from "../../shared/harness-discussions";
import { hasUserWords } from "../../shared/harness-user-words";
import { INBOX_SEPARATOR, type InboxLogRecord, inboxTextHash, noticePartOf } from "./inbox";
import { type LedgerRecord, type PromptPiece, steerReturned } from "./ledger";
import { parseNewsQuote } from "../../shared/harness-news-quote";
import { pastedBody } from "./prompt-pastes";
import { storedAnswer } from "./ask-user";
import { type Line, parseLine, toMessage } from "./transcript";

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

const ENVELOPE_END = "\n</dev3-ai-message>";

/**
 * What dev3 appended after an agent message's envelope, such as a coordinator's board, as its own text part: the
 * card shows the recorded message, and this trailer would otherwise vanish from the view. The envelope escapes a
 * body's closing tag, so the last one in the piece is dev3's own and nothing a sender wrote can follow it.
 */
function envelopeTrailer(piece: string): HarnessUserPart[] {
	const end = piece.lastIndexOf(ENVELOPE_END);
	if (end < 0) return [];
	const trailer = piece.slice(end + ENVELOPE_END.length).trim();
	return trailer ? [{ kind: "text", text: trailer }] : [];
}

/** `records` without the wordless (image-only) messages at either end: `send` trims the joined prompt, so they left nothing in it. */
function withWords(records: readonly InboxLogRecord[]): readonly InboxLogRecord[] {
	const worded = records.flatMap((record, index) => (record.chars > 0 ? [index] : []));
	return worded.length ? records.slice(worded[0], worded[worded.length - 1] + 1) : [];
}

/** The user's own parts, with their message's images on its words; nothing for a wordless message whose images nobody recorded. */
function withImages(parts: HarnessUserPart[], images: number | undefined): HarnessUserPart[] {
	if (!images) return parts.filter((part) => part.kind !== "text" || part.text);
	const at = parts.findIndex((part) => part.kind === "text");
	return at < 0 ? [{ kind: "text", text: "", images }, ...parts] : parts.map((part, index) => (index === at ? { ...part, images } : part));
}

/** Each recorded message's own text in `text`, when it is exactly these messages in order; null when any piece differs. */
export function recordedTexts(text: string, records: readonly InboxLogRecord[]): string[] | null {
	const worded = withWords(records);
	const texts = worded.length ? splitPieces(text, worded, INBOX_SEPARATOR) : text ? null : [];
	if (!texts) return null;
	const first = records.indexOf(worded[0]);
	return records.map((_, index) => texts[index - first] ?? "");
}

/** The pieces of `text` when it is exactly these recorded messages, in order; null when any piece differs. */
export function splitRecordedPrompt(text: string, records: readonly InboxLogRecord[]): HarnessUserPart[] | null {
	const texts = recordedTexts(text, records);
	if (!texts) return null;
	let pasted = 0;
	return records.flatMap((record, index): HarnessUserPart[] => {
		const piece = texts[index];
		if (record.origin) return [record.origin, ...envelopeTrailer(piece)];
		const notice = noticePartOf(record);
		if (notice) return [notice];
		const split = record.pieces ? splitComposedPrompt(piece, record.pieces) : null;
		if (!split) return withImages([{ kind: "text", text: piece }], record.images);
		// A queued message of the user's own keeps its chips; their indexes count across the whole joined turn.
		const parts = split.parts.map((part) => (part.kind === "pasted" ? { ...part, index: part.index + pasted } : part));
		pasted += split.pastes.length;
		return withImages(parts, record.images);
	});
}

/** A joined turn's pieces as one composed prompt: the inbox and the composer join with the same separator. */
function joinedPieces(records: readonly InboxLogRecord[]): PromptPiece[] {
	return withWords(records).flatMap((record) => record.pieces ?? [{ kind: "text" as const, chars: record.chars, sha256: record.sha256 }]);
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
		const news = parseNewsQuote(body);
		parts.push({ kind: "pasted", index: pastes.length, lines: pastedLineCount(body), chars: body.length, ...(news ? { news } : {}) });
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
	const records = batch.map((message) => log.get(message.id));
	if (records.every((record): record is InboxLogRecord => record !== undefined)) {
		const parts = splitRecordedPrompt(batch.map((message) => message.text.trim()).join(INBOX_SEPARATOR).trim(), records);
		if (parts) return parts;
	}
	return batch.map((message) => log.get(message.id)?.origin ?? noticePartOf(log.get(message.id)) ?? { kind: "text", text: message.text.trim() });
}

type UserMessage = Extract<HarnessTranscriptMessage, { role: "user" }>;

/** A recorded turn and what its stored prompt becomes when it matches; null when it does not. */
interface RecordedTurn {
	from: number;
	to: number;
	split: (message: UserMessage) => UserMessage | null;
	pastes?: PromptPiece[];
}

/** The log, with nothing of a thread the user removed: until its text is erased, no view may show it. */
function withoutRemoved(ledger: readonly LedgerRecord[], log: ReadonlyMap<string, InboxLogRecord>): ReadonlyMap<string, InboxLogRecord> {
	const removed = removedIds(ledger);
	if (removed.size === 0) return log;
	return new Map([...log].map(([id, record]) => [id, record.discussion && removed.has(record.discussion.id) ? { ...record, discussion: removedDiscussionPart(record.discussion.id) } : record]));
}

/** `text` without the messages of removed threads. */
function standingText(text: string, records: readonly InboxLogRecord[]): string {
	if (!records.some((record) => record.discussion?.removed)) return text;
	return (recordedTexts(text, records) ?? []).filter((piece, index) => piece && !records[index].discussion?.removed).join(INBOX_SEPARATOR);
}

/** A reply without the agent's answers in removed threads: the view gets the call, never its words. */
function withoutRemovedAnswers(message: HarnessTranscriptMessage, removed: ReadonlySet<string>): HarnessTranscriptMessage {
	if (message.role !== "assistant" || !message.blocks.some((block) => block.kind === "tool" && block.name === DISCUSSION_TOOL)) return message;
	return { ...message, blocks: message.blocks.map((block) => {
		if (block.kind !== "tool" || block.name !== DISCUSSION_TOOL) return block;
		const id = String((block.args as { discussionId?: unknown } | null)?.discussionId);
		return removed.has(id) ? { ...block, args: { discussionId: id } } : block;
	}) };
}

const removedIds = (ledger: readonly LedgerRecord[]) => new Set(ledger.flatMap((record) => (record.type === "discussion-removed" ? [record.id] : [])));

function recordedTurns(ledger: readonly LedgerRecord[], recorded: ReadonlyMap<string, InboxLogRecord>): RecordedTurn[] {
	const log = withoutRemoved(ledger, recorded);
	const ends = new Map<string, Extract<LedgerRecord, { type: "run-end" }>>();
	for (const record of ledger) if (record.type === "run-end") ends.set(record.runId, record);
	const returned = steerReturned(ledger);
	const turns: RecordedTurn[] = [];
	for (const record of ledger) {
		if (record.type === "steer") {
			if (returned(record.runId, record.inbox)) continue;
			const steered = steerTurn(record, ends.get(record.runId), log);
			if (steered) turns.push(steered);
			continue;
		}
		if (record.type !== "run-start") continue;
		const end = ends.get(record.runId);
		const window = { from: Date.parse(record.at), to: end ? Date.parse(end.at) : Number.NaN };
		if (record.inbox?.length && !record.prompt?.length) {
			const recorded = record.inbox.map((id) => log.get(id));
			if (!recorded.every((entry): entry is InboxLogRecord => entry !== undefined)) continue;
			const pastes = recorded.some((entry) => entry.pieces?.length) ? joinedPieces(recorded) : undefined;
			turns.push({ ...window, ...(pastes ? { pastes } : {}), split: (message) => {
				const parts = splitRecordedPrompt(message.text, recorded);
				return parts && { ...message, text: standingText(message.text, recorded), parts };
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

/** A steer pi took: its stored message is matched by its recorded hash, never by its words alone. */
function steerTurn(record: Extract<LedgerRecord, { type: "steer" }>, end: Extract<LedgerRecord, { type: "run-end" }> | undefined, log: ReadonlyMap<string, InboxLogRecord>): RecordedTurn | null {
	if (end?.steersUndelivered?.includes(record.inbox)) return null;
	const window = { from: Date.parse(record.at), to: end ? Date.parse(end.at) : Number.NaN };
	const pieces = record.prompt;
	if (pieces?.length) {
		return { ...window, pastes: pieces, split: (message) => {
			const split = splitComposedPrompt(message.text, pieces);
			return split && { ...message, text: split.typed, parts: split.parts, steered: true, ...(message.folds ? { folds: pastedFolds(message.folds, pieces) } : {}) };
		} };
	}
	const sent = log.get(record.inbox);
	if (!sent) return null;
	// Another agent's message keeps its sender card, and a notice its own part, as it would in a turn of its own.
	if (sent.origin || noticePartOf(sent)) return { ...window, split: (message) => {
		const parts = splitRecordedPrompt(message.text, [sent]);
		return parts && { ...message, text: standingText(message.text, [sent]), parts, steered: true };
	} };
	return { ...window, split: (message) => (splitPieces(message.text, [sent], INBOX_SEPARATOR) ? { ...message, steered: true } : null) };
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
	const removed = removedIds(ledger);
	let next = 0;
	return messages.map((message) => {
		if (message.role !== "user") return removed.size ? withoutRemovedAnswers(message, removed) : message;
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
export function pastedTextOf(message: { text: string; at: string }, ledger: readonly LedgerRecord[], index: number, log: ReadonlyMap<string, InboxLogRecord> = new Map()): string | null {
	const at = Date.parse(message.at);
	for (const turn of recordedTurns(ledger, log)) {
		if (!turn.pastes || !inWindow(at, turn)) continue;
		const split = splitComposedPrompt(message.text, turn.pastes);
		if (split) return split.pastes[index] ?? null;
	}
	return null;
}

/** Whether a stored line, a user-role message or an `ask_user` result, holds the human's own words. */
export function lineHasUserWords(line: Line, partsOf: ReturnType<typeof userPartsReader>): boolean {
	const entry = parseLine(line, true);
	if (entry?.message?.role === "toolResult") return storedAnswer(entry.message) !== null;
	const message = entry ? toMessage(entry, new Map(), () => new Map()) : null;
	return message?.role === "user" && hasUserWords(partsOf(message).message);
}

/** One stored user message as its recorded turn sent it, with its pasted texts: what the history search reads. */
export function userPartsReader(ledger: readonly LedgerRecord[], log: ReadonlyMap<string, InboxLogRecord>): (message: UserMessage) => { message: UserMessage; pastes: string[] } {
	const turns = recordedTurns(ledger, log);
	return (message) => {
		const at = Date.parse(message.at);
		for (let index = turns.length - 1; index >= 0; index--) {
			const turn = turns[index];
			if (!inWindow(at, turn)) continue;
			const split = turn.split(message);
			if (split) return { message: split, pastes: (turn.pastes && splitComposedPrompt(message.text, turn.pastes)?.pastes) || [] };
		}
		return { message, pastes: [] };
	};
}
