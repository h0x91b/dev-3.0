import { existsSync, mkdtempSync, readdirSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	enqueueInbox,
	HarnessInboxFullError,
	INBOX_DIR,
	inboxBatch,
	inboxFileId,
	inboxLedgerState,
	inboxPrompt,
	inQueueOrder,
	MAX_INBOX_BYTES,
	MAX_INBOX_MESSAGES,
	MAX_USER_INBOX_MESSAGES,
	QUEUE_FILE,
	readInbox,
	readInboxLog,
	readQueueSettings,
	removeInboxMessages,
	rewriteInboxMessage,
	writeQueueSettings,
	TORN_INBOX_FILE_MS,
	type InboxDrop,
} from "../inbox";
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

	it("reads messages back in arrival order, even within one millisecond", () => {
		const dir = fresh();
		const at = new Date("2026-12-12T00:00:00Z");
		const a = enqueueInbox(dir, "first", { now: new Date(at.getTime() + 1) });
		const b = enqueueInbox(dir, "second", { now: new Date(at.getTime() + 2) });
		const c = enqueueInbox(dir, "third", { now: new Date(at.getTime() + 2) });
		expect(readInbox(dir, []).map((message) => message.id)).toEqual([a.id, b.id, c.id]);
	});

	it("puts a first message ahead of everything already waiting", () => {
		const dir = fresh();
		enqueueInbox(dir, "a peer, while the task started");
		enqueueInbox(dir, "the task's description", { first: true });
		expect(readInbox(dir, []).map((message) => message.text)).toEqual(["the task's description", "a peer, while the task started"]);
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

	it("names each file by its message id, and removes only the named messages", () => {
		const dir = fresh();
		const a = enqueueInbox(dir, "a");
		const b = enqueueInbox(dir, "b");
		expect(files(dir).map(inboxFileId).sort()).toEqual([a.id, b.id].sort());
		expect(inboxFileId("notes.txt")).toBeNull();
		writeFileSync(join(dir, INBOX_DIR, `${a.id}.json`), "{}");
		removeInboxMessages(dir, [a.id]);
		expect(readInbox(dir, []).map((message) => message.id)).toEqual([b.id]);
		expect(files(dir)).toContain(`${a.id}.json`);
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

describe("the user's own queue", () => {
	const image = { data: "aGVsbG8=", mimeType: "image/png" };

	it("files the user's message with its images and pieces, past the traffic limit on length", () => {
		const dir = fresh();
		const long = "x".repeat(150_000);
		const own = enqueueInbox(dir, long, { user: { images: [image] } });
		const [read] = readInbox(dir, [], { maxChars: 100_000 });
		expect(read).toMatchObject({ id: own.id, from: "user", images: [image] });
		expect(readInboxLog(dir).get(own.id)?.user).toBe(true);
	});

	it("keeps the user's bound and the traffic bound apart", () => {
		const dir = fresh();
		for (let i = 0; i < MAX_USER_INBOX_MESSAGES; i++) enqueueInbox(dir, `mine ${i}`, { user: {} });
		expect(() => enqueueInbox(dir, "one more of mine", { user: {} })).toThrow(HarnessInboxFullError);
		expect(() => enqueueInbox(dir, "traffic still goes")).not.toThrow();
		// The user's messages take none of traffic's slots (review 2735 n3).
		for (let i = 1; i < MAX_INBOX_MESSAGES; i++) enqueueInbox(dir, `traffic ${i}`);
		expect(() => enqueueInbox(dir, "one traffic too many")).toThrow(HarnessInboxFullError);
	});

	it("puts the queue in the user's order, and what the order does not name after it as it arrived", () => {
		const dir = fresh();
		const a = enqueueInbox(dir, "a", { user: {} });
		const b = enqueueInbox(dir, "b", { user: {} });
		enqueueInbox(dir, "c");
		writeQueueSettings(dir, { order: [b.id, "gone", a.id], together: false });
		expect(readQueueSettings(dir)).toEqual({ order: [b.id, "gone", a.id], together: false });
		expect(inQueueOrder(readInbox(dir, []), readQueueSettings(dir).order).map((message) => message.text)).toEqual(["b", "a", "c"]);
	});

	it("reads a missing or broken queue file as arrival order, together", () => {
		const dir = fresh();
		expect(readQueueSettings(dir)).toEqual({ order: [], together: true });
		writeFileSync(join(dir, QUEUE_FILE), "{torn");
		expect(readQueueSettings(dir)).toEqual({ order: [], together: true });
	});

	it("rewrites an edited message in place, with a new log record for the view", () => {
		const dir = fresh();
		const own = enqueueInbox(dir, "before", { user: {} });
		rewriteInboxMessage(dir, { ...own, text: "after" });
		expect(readInbox(dir, []).map((message) => message.text)).toEqual(["after"]);
		expect(readInboxLog(dir).get(own.id)?.chars).toBe("after".length);
		removeInboxMessages(dir, [own.id]);
		expect(() => rewriteInboxMessage(dir, { ...own, text: "late" })).toThrow();
	});

	it("takes one message per turn when the queue does not go together", () => {
		const dir = fresh();
		enqueueInbox(dir, "a", { user: {} });
		enqueueInbox(dir, "b", { user: {} });
		expect(inboxBatch(readInbox(dir, []), 1_000, { together: false }).map((m) => m.text)).toEqual(["a"]);
		expect(inboxBatch(readInbox(dir, []), 1_000).map((m) => m.text)).toEqual(["a", "b"]);
	});

	it("bounds traffic within a joined turn, but never the user's own text", () => {
		const dir = fresh();
		enqueueInbox(dir, "x".repeat(60), { user: {} });
		enqueueInbox(dir, "y".repeat(60));
		enqueueInbox(dir, "z".repeat(60), { user: {} });
		enqueueInbox(dir, "w".repeat(60));
		const batch = inboxBatch(readInbox(dir, []), 10_000, { maxTrafficChars: 100 });
		expect(batch.map((m) => m.text[0])).toEqual(["x", "y", "z"]);
	});

	it("stops a joined turn before it carries more images than one message may", () => {
		const dir = fresh();
		for (let i = 0; i < 3; i++) enqueueInbox(dir, `pic ${i}`, { user: { images: Array.from({ length: 4 }, () => image) } });
		expect(inboxBatch(readInbox(dir, []), 10_000)).toHaveLength(2);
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

	it("settles a delivered steer once its run ended, so its file goes", () => {
		const dir = fresh();
		const own = enqueueInbox(dir, "steer me", { user: {} });
		expect(readInbox(dir, [start([]), steer(own.id), end()])).toEqual([]);
		expect(files(dir)).toEqual([]);
	});

	it("offers again a steer its run ended without delivering", () => {
		const dir = fresh();
		const own = enqueueInbox(dir, "steer me", { user: {} });
		const undelivered: LedgerRecord = { type: "run-end", runId: "r", at: "x", outcome: "aborted", piVersion: "", steersUndelivered: [own.id] };
		expect(readInbox(dir, [start([]), steer(own.id), undelivered]).map((m) => m.id)).toEqual([own.id]);
		expect(inboxLedgerState([start([]), steer(own.id), undelivered]).taken.has(own.id)).toBe(false);
	});
});
