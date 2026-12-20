/**
 * A harness task's on-disk inbox (design D3, H4a-2): one file per message dev3 delivers to the
 * agent. The run-lock holder drains it as one turn. The turn's `run-start` names the messages it
 * took and its `run-end` says whether pi got them, so a message pi had is never sent twice and
 * one a turn could not deliver (refused, failed before the prompt) waits for the next turn.
 */
import { createHash, randomUUID } from "node:crypto";
import { appendFileSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { HarnessAgentMessagePart } from "../../shared/harness-conversation";
import type { LedgerRecord } from "./ledger";

export const INBOX_DIR = "inbox";
/** One line per queued message: what the view needs to show who sent it, kept after its file goes. */
export const INBOX_LOG_FILE = "messages.jsonl";
/** Past either bound a new message is refused, so a task nothing drains cannot fill the disk. */
export const MAX_INBOX_MESSAGES = 50;
export const MAX_INBOX_BYTES = 2_000_000;
/**
 * What another agent, a hand-off or a description can deliver in one message, and one turn takes from the inbox: below
 * the user's own limit, so traffic nobody typed cannot fill a turn with a megabyte.
 */
export const MAX_INBOX_MESSAGE_CHARS = 100_000;
/** An unreadable file older than this is no longer being written: it is dropped, not skipped forever. */
export const TORN_INBOX_FILE_MS = 5 * 60_000;

export interface InboxMessage {
	id: string;
	at: string;
	text: string;
}

/**
 * What dev3 recorded when it queued a message: its trimmed length and hash, so the view can find exactly this
 * text in pi's stored prompt, and its sender when another agent sent it. The only source of a traffic card.
 */
export interface InboxLogRecord {
	id: string;
	chars: number;
	sha256: string;
	origin?: HarnessAgentMessagePart;
}

export function inboxTextHash(text: string): string {
	return createHash("sha256").update(text).digest("hex");
}

/** The recorded messages by id; a torn or unknown line is skipped. */
export function readInboxLog(dir: string): Map<string, InboxLogRecord> {
	const path = join(dir, INBOX_LOG_FILE);
	const records = new Map<string, InboxLogRecord>();
	if (!existsSync(path)) return records;
	for (const line of readFileSync(path, "utf8").split("\n")) {
		if (!line.trim()) continue;
		try {
			const record = JSON.parse(line) as InboxLogRecord;
			if (typeof record?.id === "string" && typeof record.chars === "number" && typeof record.sha256 === "string") records.set(record.id, record);
		} catch {
			// Torn by a crash mid-append.
		}
	}
	return records;
}

export class HarnessInboxFullError extends Error {
	constructor(readonly queued: number) {
		super(`The harness task already has ${queued} queued messages waiting for its next turn`);
		this.name = "HarnessInboxFullError";
	}
}

function inboxPath(dir: string): string {
	return join(dir, INBOX_DIR);
}

const STAMP_DIGITS = 15;
const FILE_NAME = new RegExp(`^\\d{${STAMP_DIGITS}}-(.+)\\.json$`);

function inboxFileName(stamp: number, id: string): string {
	return `${String(stamp).padStart(STAMP_DIGITS, "0")}-${id}.json`;
}

/** The message id an inbox file name carries, or null for a file that is not a message. */
export function inboxFileId(name: string): string | null {
	return FILE_NAME.exec(name)?.[1] ?? null;
}

function inboxFiles(dir: string): string[] {
	try {
		return readdirSync(inboxPath(dir)).filter((name) => inboxFileId(name) !== null).sort();
	} catch {
		return [];
	}
}

/** Strictly increasing in this process, so two messages within one millisecond keep their order. */
let lastStamp = 0;

/**
 * Queues `text`; the name sorts by arrival, and an exclusive create never overwrites another message.
 * `first` puts it ahead of everything already waiting (a task's description, decision B).
 */
export function enqueueInbox(dir: string, text: string, options: { now?: Date; first?: boolean; origin?: HarnessAgentMessagePart } = {}): InboxMessage {
	const now = options.now ?? new Date();
	const files = inboxFiles(dir);
	let bytes = Buffer.byteLength(text);
	for (const name of files) {
		try {
			bytes += statSync(join(inboxPath(dir), name)).size;
		} catch {
			// Taken meanwhile.
		}
	}
	if (files.length >= MAX_INBOX_MESSAGES || bytes > MAX_INBOX_BYTES) throw new HarnessInboxFullError(files.length);
	const message: InboxMessage = { id: randomUUID(), at: now.toISOString(), text };
	mkdirSync(inboxPath(dir), { recursive: true });
	// Recorded before the message exists: a message with no record would show as plain text, never the reverse.
	const sent = text.trim();
	const record: InboxLogRecord = { id: message.id, chars: sent.length, sha256: inboxTextHash(sent), ...(options.origin ? { origin: options.origin } : {}) };
	appendFileSync(join(dir, INBOX_LOG_FILE), `${JSON.stringify(record)}\n`);
	let stamp = 0;
	if (!options.first) stamp = lastStamp = Math.max(now.getTime(), lastStamp + 1);
	writeFileSync(join(inboxPath(dir), inboxFileName(stamp, message.id)), JSON.stringify(message), { flag: "wx" });
	return message;
}

/**
 * What the ledger says about queued messages: `taken` ones are not sent again; `settled` ones belong
 * to a turn that has ended, so their files can go. A run with no `run-end` may still be running, or
 * died with dev3 not knowing whether pi had them: taken, at most once.
 */
export function inboxLedgerState(records: LedgerRecord[]): { taken: Set<string>; settled: Set<string> } {
	const ends = new Map<string, Extract<LedgerRecord, { type: "run-end" }>>();
	for (const record of records) if (record.type === "run-end") ends.set(record.runId, record);
	const taken = new Set<string>();
	const settled = new Set<string>();
	for (const record of records) {
		if (record.type !== "run-start" || !record.inbox) continue;
		const end = ends.get(record.runId);
		if (end?.promptSent === false) continue;
		for (const id of record.inbox) {
			taken.add(id);
			if (end) settled.add(id);
		}
	}
	return { taken, settled };
}

export type InboxDrop = { id: string | null; reason: "unreadable" | "oversized" | "overWindow"; bytes: number };

/**
 * The waiting messages in arrival order. A taken message is never returned, and its file goes once its
 * turn has ended. A file still being written is skipped; one unreadable past `TORN_INBOX_FILE_MS`, or
 * one longer than `maxChars`, is dropped through `onDrop` so it cannot hold up the queue behind it.
 */
export function readInbox(
	dir: string,
	records: LedgerRecord[],
	options: { maxChars?: number; now?: number; onDrop?: (drop: InboxDrop) => void } = {},
): InboxMessage[] {
	const { taken, settled } = inboxLedgerState(records);
	const now = options.now ?? Date.now();
	const waiting: InboxMessage[] = [];
	for (const name of inboxFiles(dir)) {
		const path = join(inboxPath(dir), name);
		const id = inboxFileId(name);
		if (id && taken.has(id)) {
			if (settled.has(id)) rmSync(path, { force: true });
			continue;
		}
		let message: InboxMessage | null = null;
		let bytes = 0;
		try {
			const raw = readFileSync(path, "utf8");
			bytes = Buffer.byteLength(raw);
			const parsed = JSON.parse(raw) as InboxMessage;
			if (typeof parsed?.id === "string" && typeof parsed.text === "string") message = parsed;
		} catch {
			// Being written, or torn by a crash.
		}
		if (!message) {
			let age = 0;
			try {
				age = now - statSync(path).mtimeMs;
			} catch {
				continue;
			}
			if (age > TORN_INBOX_FILE_MS) {
				rmSync(path, { force: true });
				options.onDrop?.({ id, reason: "unreadable", bytes });
			}
			continue;
		}
		if (options.maxChars !== undefined && message.text.trim().length > options.maxChars) {
			rmSync(path, { force: true });
			options.onDrop?.({ id: message.id, reason: "oversized", bytes });
			continue;
		}
		waiting.push(message);
	}
	return waiting;
}

/** The messages one turn takes: oldest first, as many as fit in `maxChars` together, at least one. */
export function inboxBatch(messages: InboxMessage[], maxChars: number): InboxMessage[] {
	const batch: InboxMessage[] = [];
	let size = 0;
	for (const message of messages) {
		const added = message.text.trim().length + (batch.length ? INBOX_SEPARATOR.length : 0);
		if (batch.length && size + added > maxChars) break;
		batch.push(message);
		size += added;
	}
	return batch;
}

export const INBOX_SEPARATOR = "\n\n";

export function inboxPrompt(batch: InboxMessage[]): string {
	return batch.map((message) => message.text.trim()).join(INBOX_SEPARATOR);
}

/** Removes the files of messages a turn delivered to pi. */
export function removeInboxMessages(dir: string, ids: readonly string[]): void {
	if (ids.length === 0) return;
	const wanted = new Set(ids);
	for (const name of inboxFiles(dir)) {
		const id = inboxFileId(name);
		if (id && wanted.has(id)) rmSync(join(inboxPath(dir), name), { force: true });
	}
}
