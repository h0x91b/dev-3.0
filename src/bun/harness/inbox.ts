/**
 * A harness task's on-disk inbox (design D3, H4a-2): one file per message dev3 delivers to the
 * agent. The run-lock holder drains it as one turn, and the turn's `run-start` names the messages
 * it took, so a dev3 that dies before removing them never sends them twice.
 */
import { randomUUID } from "node:crypto";
import { mkdirSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { LedgerRecord } from "./ledger";

export const INBOX_DIR = "inbox";

export interface InboxMessage {
	id: string;
	at: string;
	text: string;
}

function inboxPath(dir: string): string {
	return join(dir, INBOX_DIR);
}

/** Strictly increasing in this process, so two messages within one millisecond keep their order. */
let lastStamp = 0;

/** Queues `text`; the name sorts by arrival, and an exclusive create never overwrites another message. */
export function enqueueInbox(dir: string, text: string, now = new Date()): InboxMessage {
	const message: InboxMessage = { id: randomUUID(), at: now.toISOString(), text };
	mkdirSync(inboxPath(dir), { recursive: true });
	lastStamp = Math.max(now.getTime(), lastStamp + 1);
	const name = `${String(lastStamp).padStart(15, "0")}-${message.id}.json`;
	writeFileSync(join(inboxPath(dir), name), JSON.stringify(message), { flag: "wx" });
	return message;
}

/** The ids a turn already took: `run-start` records them before the files go. */
export function drainedInboxIds(records: LedgerRecord[]): Set<string> {
	const ids = new Set<string>();
	for (const record of records) if (record.type === "run-start") for (const id of record.inbox ?? []) ids.add(id);
	return ids;
}

/**
 * The waiting messages in arrival order. One taken by a turn whose files outlived it is removed;
 * one still being written (or torn by a crash) is skipped and read on a later drain.
 */
export function readInbox(dir: string, records: LedgerRecord[]): InboxMessage[] {
	let names: string[];
	try {
		names = readdirSync(inboxPath(dir)).filter((name) => name.endsWith(".json")).sort();
	} catch {
		return [];
	}
	const drained = drainedInboxIds(records);
	const waiting: InboxMessage[] = [];
	for (const name of names) {
		let message: InboxMessage;
		try {
			message = JSON.parse(readFileSync(join(inboxPath(dir), name), "utf8")) as InboxMessage;
		} catch {
			continue;
		}
		if (typeof message?.id !== "string" || typeof message.text !== "string") continue;
		if (drained.has(message.id)) rmSync(join(inboxPath(dir), name), { force: true });
		else waiting.push(message);
	}
	return waiting;
}

/** The messages one turn takes: oldest first, as many as fit in `maxChars` together, at least one. */
export function inboxBatch(messages: InboxMessage[], maxChars: number): InboxMessage[] {
	const batch: InboxMessage[] = [];
	let size = 0;
	for (const message of messages) {
		const added = message.text.length + (batch.length ? INBOX_SEPARATOR.length : 0);
		if (batch.length && size + added > maxChars) break;
		batch.push(message);
		size += added;
	}
	return batch;
}

const INBOX_SEPARATOR = "\n\n";

export function inboxPrompt(batch: InboxMessage[]): string {
	return batch.map((message) => message.text.trim()).join(INBOX_SEPARATOR);
}

/** Removes the files of messages a turn's `run-start` has named. */
export function removeInboxMessages(dir: string, ids: readonly string[]): void {
	if (ids.length === 0) return;
	const wanted = new Set(ids);
	let names: string[];
	try {
		names = readdirSync(inboxPath(dir));
	} catch {
		return;
	}
	for (const name of names) {
		const id = name.replace(/\.json$/, "").slice(16);
		if (wanted.has(id)) rmSync(join(inboxPath(dir), name), { force: true });
	}
}
