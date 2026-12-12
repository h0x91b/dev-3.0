/**
 * Who said what in a user-role turn (review 2575 B1). A turn dev3 drained from the inbox is the recorded
 * messages joined by `INBOX_SEPARATOR`; each piece is checked against its recorded length and hash, and only a
 * piece that matches gets its recorded sender. Nothing is parsed out of the text, so a body that imitates an
 * envelope, the user's own words and the task's description can never become another agent's card.
 */
import type { HarnessTranscriptMessage, HarnessUserPart } from "../../shared/harness-conversation";
import { INBOX_SEPARATOR, type InboxLogRecord, inboxTextHash } from "./inbox";
import type { LedgerRecord } from "./ledger";

/** pi's timestamps and the ledger's come from the same clock, a few milliseconds apart at most. */
const CLOCK_SLACK_MS = 1_000;

/** The pieces of `text` when it is exactly these recorded messages, in order; null when any piece differs. */
export function splitRecordedPrompt(text: string, records: readonly InboxLogRecord[]): HarnessUserPart[] | null {
	// Cheap first: most stored prompts are not this turn's, and their length already says so.
	const length = records.reduce((sum, record) => sum + record.chars, 0) + INBOX_SEPARATOR.length * Math.max(0, records.length - 1);
	if (records.length === 0 || length !== text.length) return null;
	const parts: HarnessUserPart[] = [];
	let at = 0;
	for (const [index, record] of records.entries()) {
		if (index > 0) {
			if (text.slice(at, at + INBOX_SEPARATOR.length) !== INBOX_SEPARATOR) return null;
			at += INBOX_SEPARATOR.length;
		}
		const piece = text.slice(at, at + record.chars);
		if (piece.length !== record.chars || inboxTextHash(piece) !== record.sha256) return null;
		parts.push(record.origin ?? { kind: "text", text: piece });
		at += record.chars;
	}
	return parts;
}

/** The parts the view shows for a batch it is about to send: each recorded sender, or the text as is. */
export function batchParts(batch: readonly { id: string; text: string }[], log: ReadonlyMap<string, InboxLogRecord>): HarnessUserPart[] {
	return batch.map((message) => log.get(message.id)?.origin ?? { kind: "text", text: message.text.trim() });
}

/**
 * Gives each stored user message the parts of the inbox turn that sent it. Turns are matched in order, each
 * at most once; a message that matches none (the user's own send, a turn whose records are gone) keeps
 * only its text.
 */
export function withUserParts(
	messages: HarnessTranscriptMessage[],
	ledger: readonly LedgerRecord[],
	log: ReadonlyMap<string, InboxLogRecord>,
): HarnessTranscriptMessage[] {
	const ends = new Map<string, Extract<LedgerRecord, { type: "run-end" }>>();
	for (const record of ledger) if (record.type === "run-end") ends.set(record.runId, record);
	const turns: { records: InboxLogRecord[]; from: number; to: number }[] = [];
	for (const record of ledger) {
		if (record.type !== "run-start" || !record.inbox?.length) continue;
		const end = ends.get(record.runId);
		const recorded = record.inbox.map((id) => log.get(id));
		if (!recorded.every((entry): entry is InboxLogRecord => entry !== undefined)) continue;
		turns.push({ records: recorded, from: Date.parse(record.at), to: end ? Date.parse(end.at) : Number.NaN });
	}
	if (turns.length === 0) return messages;
	let next = 0;
	return messages.map((message) => {
		if (message.role !== "user") return message;
		const at = Date.parse(message.at);
		for (let index = next; index < turns.length; index++) {
			const turn = turns[index];
			// pi stores the prompt while its run holds the lock: the same words typed in another run are not this one.
			if (at < turn.from - CLOCK_SLACK_MS || at > turn.to + CLOCK_SLACK_MS) continue;
			const parts = splitRecordedPrompt(message.text, turn.records);
			if (!parts) continue;
			next = index + 1;
			return { ...message, parts };
		}
		return message;
	});
}
