import { existsSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { enqueueInbox, HarnessInboxFullError, INBOX_DIR, inboxBatch, inboxLedgerState, MAX_INBOX_BYTES, MAX_INBOX_MESSAGES, readInbox, removeInboxMessages, TORN_INBOX_FILE_MS, type InboxDrop } from "../inbox";
import type { LedgerRecord } from "../ledger";

const fresh = () => mkdtempSync(join(tmpdir(), "harness-inbox-"));
const start = (inbox: string[], runId = "r"): LedgerRecord => ({ type: "run-start", runId, at: "x", pid: 1, instance: "i", inbox });
const end = (runId = "r", promptSent?: boolean): LedgerRecord => ({
	type: "run-end",
	runId,
	at: "x",
	outcome: promptSent === false ? "refused" : "settled",
	piVersion: "",
	...(promptSent === undefined ? {} : { promptSent }),
});
const files = (dir: string) => readdirSync(join(dir, INBOX_DIR));

describe("harness inbox", () => {
	it("reads a message two processes filed at the same moment as one, and removes both files with it", () => {
		const dir = fresh();
		for (const second of [1, 2]) enqueueInbox(dir, "reminder", { id: "scheduled-1", now: new Date(`2026-12-22T00:00:0${second}Z`) });
		expect(files(dir)).toHaveLength(2);
		expect(readInbox(dir, []).map((message) => message.id)).toEqual(["scheduled-1"]);
		removeInboxMessages(dir, ["scheduled-1"]);
		expect(files(dir)).toEqual([]);
	});

	it("never offers a message a turn took; its file goes once that turn has ended", () => {
		const dir = fresh();
		const taken = enqueueInbox(dir, "taken");
		enqueueInbox(dir, "waiting");
		expect(readInbox(dir, [start([taken.id])]).map((message) => message.text)).toEqual(["waiting"]);
		expect(files(dir)).toHaveLength(2);
		expect(readInbox(dir, [start([taken.id]), end()]).map((message) => message.text)).toEqual(["waiting"]);
		expect(files(dir)).toHaveLength(1);
	});

	it("offers again a message whose turn ended before pi had the prompt", () => {
		const dir = fresh();
		const handedBack = enqueueInbox(dir, "refused turn");
		expect(readInbox(dir, [start([handedBack.id]), end("r", false)]).map((message) => message.id)).toEqual([handedBack.id]);
		expect(readInbox(dir, [start([handedBack.id]), end("r", true)])).toEqual([]);
	});

	it("skips a file still being written, and drops one that stayed unreadable", () => {
		const dir = fresh();
		enqueueInbox(dir, "whole");
		// Sorts ahead of the whole one: a torn file must not hide the messages behind it.
		const torn = join(dir, INBOX_DIR, "000000000000000-torn.json");
		writeFileSync(torn, '{"id":"torn","te');
		const drops: InboxDrop[] = [];
		expect(readInbox(dir, [], { onDrop: (drop) => drops.push(drop) }).map((message) => message.text)).toEqual(["whole"]);
		expect(existsSync(torn)).toBe(true);
		writeFileSync(torn, JSON.stringify({ id: "torn", at: "x", text: "late" }));
		expect(readInbox(dir, []).map((message) => message.text)).toEqual(["late", "whole"]);
		writeFileSync(torn, '{"id":"torn","te');
		const old = (Date.now() - TORN_INBOX_FILE_MS - 1_000) / 1_000;
		utimesSync(torn, old, old);
		expect(readInbox(dir, [], { onDrop: (drop) => drops.push(drop) }).map((message) => message.text)).toEqual(["whole"]);
		expect(existsSync(torn)).toBe(false);
		expect(drops).toEqual([{ id: "torn", reason: "unreadable", bytes: 16 }]);
	});

	it("drops a message too long to send, so the ones behind it still go", () => {
		const dir = fresh();
		const big = enqueueInbox(dir, "x".repeat(50));
		enqueueInbox(dir, "small");
		const drops: InboxDrop[] = [];
		expect(readInbox(dir, [], { maxChars: 10, onDrop: (drop) => drops.push(drop) }).map((message) => message.text)).toEqual(["small"]);
		expect(drops).toEqual([expect.objectContaining({ id: big.id, reason: "oversized" })]);
		expect(files(dir)).toHaveLength(1);
	});

	it("refuses a message past the inbox's count or size bound", () => {
		const dir = fresh();
		for (let i = 0; i < MAX_INBOX_MESSAGES; i++) enqueueInbox(dir, `m${i}`);
		expect(() => enqueueInbox(dir, "one more")).toThrow(HarnessInboxFullError);
		const other = fresh();
		enqueueInbox(other, "x".repeat(MAX_INBOX_BYTES / 2));
		expect(() => enqueueInbox(other, "x".repeat(MAX_INBOX_BYTES / 2))).toThrow(HarnessInboxFullError);
		expect(files(other)).toHaveLength(1);
	});
});

describe("the user's own queue", () => {
	it("bounds traffic within a joined turn, but never the user's own text", () => {
		const dir = fresh();
		enqueueInbox(dir, "x".repeat(60), { user: {} });
		enqueueInbox(dir, "y".repeat(60));
		enqueueInbox(dir, "z".repeat(60), { user: {} });
		enqueueInbox(dir, "w".repeat(60));
		const batch = inboxBatch(readInbox(dir, []), 10_000, { maxTrafficChars: 100 });
		expect(batch.map((m) => m.text[0])).toEqual(["x", "y", "z"]);
	});
});

describe("steers in the ledger", () => {
	const steer = (inbox: string, runId = "r"): LedgerRecord => ({ type: "steer", runId, at: "x", inbox });

	it("takes a steer at once, so it never shows as waiting while its run may still deliver it", () => {
		const dir = fresh();
		const own = enqueueInbox(dir, "steer me", { user: {} });
		expect(readInbox(dir, [start([]), steer(own.id)])).toEqual([]);
		expect(existsSync(join(dir, INBOX_DIR, files(dir)[0]))).toBe(true);
	});

	it("offers again a steer its run ended without delivering", () => {
		const dir = fresh();
		const own = enqueueInbox(dir, "steer me", { user: {} });
		const undelivered: LedgerRecord = { type: "run-end", runId: "r", at: "x", outcome: "aborted", piVersion: "", steersUndelivered: [own.id] };
		expect(readInbox(dir, [start([]), steer(own.id), undelivered]).map((m) => m.id)).toEqual([own.id]);
		expect(inboxLedgerState([start([]), steer(own.id), undelivered]).taken.has(own.id)).toBe(false);
	});
});
