import { existsSync, mkdtempSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { enqueueInbox, INBOX_DIR, inboxBatch, inboxPrompt, readInbox, removeInboxMessages } from "../inbox";
import type { LedgerRecord } from "../ledger";

const fresh = () => mkdtempSync(join(tmpdir(), "harness-inbox-"));
const start = (inbox: string[]): LedgerRecord => ({ type: "run-start", runId: "r", at: "x", pid: 1, instance: "i", inbox });

describe("harness inbox", () => {
	it("reads messages back in arrival order, even within one millisecond", () => {
		const dir = fresh();
		const at = new Date("2026-12-12T00:00:00Z");
		const a = enqueueInbox(dir, "first", new Date(at.getTime() + 1));
		const b = enqueueInbox(dir, "second", new Date(at.getTime() + 2));
		const c = enqueueInbox(dir, "third", new Date(at.getTime() + 2));
		expect(readInbox(dir, []).map((message) => message.id)).toEqual([a.id, b.id, c.id]);
	});

	it("never offers a message a turn already took, and removes its leftover file", () => {
		const dir = fresh();
		const taken = enqueueInbox(dir, "taken");
		const waiting = enqueueInbox(dir, "waiting");
		expect(readInbox(dir, [start([taken.id])]).map((message) => message.text)).toEqual(["waiting"]);
		expect(readdirSync(join(dir, INBOX_DIR))).toHaveLength(1);
		removeInboxMessages(dir, [waiting.id]);
		expect(readdirSync(join(dir, INBOX_DIR))).toEqual([]);
	});

	it("skips a file still being written, and reads it on a later drain", () => {
		const dir = fresh();
		enqueueInbox(dir, "whole");
		// Sorts ahead of the whole one: a torn file must not hide the messages behind it.
		const torn = join(dir, INBOX_DIR, "000000000000000-torn.json");
		writeFileSync(torn, '{"id":"torn","te');
		expect(readInbox(dir, []).map((message) => message.text)).toEqual(["whole"]);
		expect(existsSync(torn)).toBe(true);
		writeFileSync(torn, JSON.stringify({ id: "torn", at: "x", text: "late" }));
		expect(readInbox(dir, []).map((message) => message.text)).toEqual(["late", "whole"]);
	});

	it("batches the oldest messages that fit together, and always at least one", () => {
		const messages = ["aaaa", "bbbb", "cccc"].map((text, i) => ({ id: String(i), at: "x", text }));
		expect(inboxBatch(messages, 10).map((message) => message.id)).toEqual(["0", "1"]);
		expect(inboxBatch(messages, 2).map((message) => message.id)).toEqual(["0"]);
		expect(inboxPrompt(inboxBatch(messages, 100))).toBe("aaaa\n\nbbbb\n\ncccc");
	});

	it("reads nothing when no message was ever queued", () => {
		expect(readInbox(fresh(), [])).toEqual([]);
	});
});
