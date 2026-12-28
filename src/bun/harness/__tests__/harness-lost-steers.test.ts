import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { enqueueInbox, fileNotice, inboxLedgerState, readInbox } from "../inbox";
import { discussionNotices } from "../discussions";
import { appendLedger, latestRun, readLedger } from "../ledger";
import { returnLostSteers } from "../lost-steers";
import { recoveryFor, saveInput } from "../recovery";
import { readHarnessTranscript } from "../transcript";

const DEAD_PID = 2 ** 30;
const at = (second: number) => new Date(Date.UTC(2026, 11, 22, 12, 0, second)).toISOString();
const origin = { kind: "agent-message", from: { kind: "reminder", label: "Own reminder" }, body: "b" } as const;

/** A run that began at second 10, took `steers`, and died with dev3. */
function crashed(steers: { id: string; text: string; user?: true }[], options: { pid?: number; stored?: (string | null)[]; raw?: string; image?: boolean } = {}) {
	const dir = mkdtempSync(join(tmpdir(), "harness-lost-steers-"));
	appendLedger(dir, { type: "run-start", runId: "run", at: at(10), pid: options.pid ?? DEAD_PID, instance: "gone" });
	for (const { id, text, user } of steers) {
		enqueueInbox(dir, text, user ? { id, user: {} } : { id, origin });
		appendLedger(dir, { type: "steer", runId: "run", at: at(11), inbox: id });
	}
	if (options.stored) {
		const line = (text: string, second: number) => JSON.stringify({ type: "message", id: `m${second}`, timestamp: at(second), message: { role: "user", content: [{ type: "text", text }, ...(options.image ? [{ type: "image", data: "aGk=", mimeType: "image/png" }] : [])] } });
		// An earlier turn said the same words: they prove nothing about this run.
		const rows = [line("reminder one", 1), ...options.stored.flatMap((text, index) => (text === null ? [] : [line(text, 12 + index)]))];
		writeFileSync(join(dir, "2026_dev3-task.jsonl"), `${rows.join("\n")}\n${options.raw ?? ""}`);
	}
	return dir;
}
const waiting = (dir: string) => readInbox(dir, readLedger(dir)).map((message) => message.id);

describe("steers of a run dev3 died in", () => {
	it("puts the ones pi never stored back in the queue, once", () => {
		const dir = crashed([{ id: "a", text: "reminder one" }, { id: "b", text: "reminder two" }], { stored: ["the prompt", "reminder one"] });
		expect(waiting(dir)).toEqual([]);
		expect(returnLostSteers(dir, "task")).toEqual(["b"]);
		expect(waiting(dir)).toEqual(["b"]);
		expect(latestRun(readLedger(dir))?.steers).toEqual(["a"]);
		expect(returnLostSteers(dir, "task")).toEqual([]);
		// The next run takes it: the old record does not free it again.
		appendLedger(dir, { type: "run-start", runId: "next", at: at(30), pid: DEAD_PID, instance: "i" });
		appendLedger(dir, { type: "steer", runId: "next", at: at(31), inbox: "b" });
		expect(inboxLedgerState(readLedger(dir)).taken).toEqual(new Set(["a", "b"]));
	});

	it.each([
		["the stored conversation has a message no record explains", { stored: ["the prompt", "an expanded skill"] }],
		["the file is torn", { stored: ["the prompt"], raw: '{"type":"mess' }],
		["the process that ran it still lives", { stored: ["the prompt"], pid: process.pid }],
	])("leaves them taken when %s", (_case, options) => {
		const dir = crashed([{ id: "a", text: "reminder one" }], options);
		expect(returnLostSteers(dir, "task")).toEqual([]);
		expect(waiting(dir)).toEqual([]);
	});

	it.each([[undefined, ["began", "a"]], [["the prompt"], ["a"]]])("returns the queued message it began with only when pi stored nothing: %j", (stored, returned) => {
		const dir = mkdtempSync(join(tmpdir(), "harness-lost-steers-"));
		enqueueInbox(dir, "the prompt", { id: "began", user: {} });
		appendLedger(dir, { type: "run-start", runId: "run", at: at(10), pid: DEAD_PID, instance: "gone", inbox: ["began"] });
		enqueueInbox(dir, "reminder one", { id: "a", origin });
		appendLedger(dir, { type: "steer", runId: "run", at: at(11), inbox: "a" });
		if (stored) writeFileSync(join(dir, "2026_dev3-task.jsonl"), `${JSON.stringify({ type: "message", id: "m", timestamp: at(12), message: { role: "user", content: stored[0] } })}\n`);
		expect(returnLostSteers(dir, "task")).toEqual(returned);
		expect(waiting(dir)).toEqual(returned);
		expect(returnLostSteers(dir, "task")).toEqual([]);
	});

	it.each([true, false])("goes on by itself when the user wrote in a discussion before the model's first word, stored: %s", async (stored) => {
		const dir = mkdtempSync(join(tmpdir(), "harness-lost-steers-"));
		const sent = new Date().toISOString();
		const checkpoint = { ...saveInput(dir, { text: "the prompt", images: [], pastes: [] }, "binding", sent), worktree: "tree" };
		appendLedger(dir, { type: "run-start", runId: "run", at: sent, pid: DEAD_PID, instance: "gone", checkpoint, goesOn: true });
		appendLedger(dir, { type: "discussion-opened", at: sent, id: "d-1", anchor: { entryId: "e", quote: "q", before: "", after: "", nth: 0 }, anchorAt: sent, text: "my remark", notice: "n-1" });
		const [{ text, part }] = discussionNotices(readLedger(dir));
		fileNotice(dir, "n-1", text, part);
		appendLedger(dir, { type: "steer", runId: "run", at: sent, inbox: "n-1" });
		const line = (index: number, said: string) => JSON.stringify({ type: "message", id: `m${index}`, parentId: index ? `m${index - 1}` : null, timestamp: sent, message: { role: "user", content: said } });
		writeFileSync(join(dir, "2026_dev3-task.jsonl"), `${["the prompt", ...(stored ? [text] : [])].map((said, index) => line(index, said)).join("\n")}\n`);

		returnLostSteers(dir, "task");
		const records = readLedger(dir);
		const { messages } = await readHarnessTranscript(dir, "dev3-task");
		expect(recoveryFor(dir, records, messages, join(dir, "2026_dev3-task.jsonl"))?.plan.automatic).toBe(true);
		// Read with the turn that goes on, or sent again: once either way.
		expect(discussionNotices(records).map(({ notice }) => notice)).toEqual(stored ? [] : ["n-1"]);
	});
});
