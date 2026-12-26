import { SessionManager } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js";
import { existsSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planTopicFold, readFolded } from "../context-edit";
import { discussionCleanup } from "../discussion-cleanup";
import { eraseDiscussions, type OpenSession } from "../discussion-erase";
import { shownDiscussions, discussionText, discussionThreads } from "../discussions";
import { fileNotice, INBOX_DIR } from "../inbox";
import { appendLedger, harnessSessionId, type LedgerRecord, readLedger } from "../ledger";

const TASK = "t1";
const usage = { input: 700, output: 30, cacheRead: 0, cacheWrite: 0, totalTokens: 730, cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0.5 } };
type Block = { type: string; [key: string]: unknown };
const text = (value: string): Block => ({ type: "text", text: value });
const call = (id: string, name: string, args: object): Block => ({ type: "toolCall", id, name, arguments: args });
const thinking = (value: string): Block => ({ type: "thinking", thinking: value, thinkingSignature: "sig" });
const anchor = (quote: string) => ({ entryId: "a1", quote, before: "", after: "", nth: 0 });

let dir = "";
let session: ReturnType<typeof SessionManager.open>;
let runs = 0;
const tick = () => vi.setSystemTime(Date.now() + 1_000);
const now = () => (tick(), new Date().toISOString());
const log = (record: object) => appendLedger(dir, record as LedgerRecord);
const open = () => session as unknown as OpenSession;
const file = () => session.getSessionFile() as string;
const reopen = () => (session = SessionManager.open(file(), dir));

const user = (value: string) => (tick(), session.appendMessage({ role: "user", content: [text(value)], timestamp: Date.now() } as never));
const agent = (...content: Block[]) => (tick(), session.appendMessage({ role: "assistant", content, api: "x", provider: "p", model: "m", usage, stopReason: "stop", timestamp: Date.now() } as never));
const result = (id: string, name: string, value: string) => (tick(), session.appendMessage({ role: "toolResult", toolCallId: id, toolName: name, content: [text(value)], isError: false, timestamp: Date.now() } as never));

function ask(id: string, words: string): string {
	const notice = `n-${id}-${words.length}`;
	if (readLedger(dir).some((record) => record.type === "discussion-opened" && record.id === id)) log({ type: "discussion-message", at: now(), id, text: words, notice });
	else log({ type: "discussion-opened", at: now(), id, anchor: anchor(`quote-${id}`), anchorAt: now(), text: words, notice });
	return notice;
}
const noticeTexts = (notice: string): string => {
	const thread = discussionThreads(readLedger(dir)).find((each) => each.messages.some((message) => message.id === notice))!;
	const index = thread.messages.findIndex((message) => message.id === notice);
	return fileNotice(dir, notice, discussionText(thread, index), { kind: "discussion", id: thread.id, messageId: notice, entryId: "a1", quote: thread.anchor!.quote, text: thread.messages[index].text }).text;
};
/** A turn that began with these queued messages, answered by `work`. */
function turn(inbox: string[], work: () => void, filed: Record<string, string> = {}): string {
	const runId = `r${++runs}`;
	const texts = inbox.map((id) => filed[id] ?? noticeTexts(id));
	log({ type: "run-start", runId, at: now(), pid: 1, instance: "i", inbox });
	user(texts.map((each) => each.trim()).join("\n\n"));
	work();
	log({ type: "run-end", runId, at: now(), outcome: "settled", piVersion: "1.7.0" });
	return runId;
}
const said = (value: string, reply = "ok") => {
	const runId = `r${++runs}`;
	log({ type: "run-start", runId, at: now(), pid: 1, instance: "i" });
	const id = user(value);
	agent(text(reply));
	log({ type: "run-end", runId, at: now(), outcome: "settled", piVersion: "1.7.0" });
	return id;
};
const answer = (id: string, words: string, callId = `c-${id}`) => {
	agent(thinking(`thinking of ${words}`), call(callId, "reply_in_discussion", { discussionId: id, text: words }));
	result(callId, "reply_in_discussion", `The user sees your answer in discussion ${id}.`);
	log({ type: "discussion-replied", at: now(), id, runId: `r${runs}`, toolCallId: callId, text: words, answers: [] });
};
const remove = (id: string) => log({ type: "discussion-removed", at: now(), id });
const erase = (...ids: string[]) => eraseDiscussions(dir, open(), ids);
const sent = () => JSON.stringify(session.buildSessionContext().messages);
const onDisk = () => (readdirSync(dir, { recursive: true, withFileTypes: true }).filter((entry) => entry.isFile()).map((entry) => readFileSync(join(entry.parentPath, entry.name), "utf8")).join("\n"));
const ids = () => session.getBranch().map((entry) => entry.id);

beforeEach(() => {
	vi.useFakeTimers({ toFake: ["Date"], now: new Date("2026-12-24T10:00:00.000Z") });
	dir = mkdtempSync(join(tmpdir(), "dev3-discussion-erase-"));
	session = SessionManager.create("/work", dir, { id: harnessSessionId(TASK) });
	runs = 0;
	said("Plan the client", "A 30-second timeout");
});
afterEach(() => {
	vi.useRealTimers();
	rmSync(dir, { recursive: true, force: true });
});

describe("a removed discussion leaves the disk", () => {
	it("takes the question, the quote, the thinking and the answer out of every file, and moves no other byte", () => {
		turn([ask("d-1", "SECRET question")], () => answer("d-1", "SECRET answer"));
		said("Go on", "going on");
		remove("d-1");
		const before = readFileSync(file(), "utf8").split("\n");
		const branch = ids();
		expect(onDisk()).toMatch(/SECRET.*quote-d-1/s);
		erase("d-1");
		expect(onDisk()).not.toMatch(/SECRET|quote-d-1/);
		expect(sent()).not.toMatch(/SECRET|quote-d-1|d-1/);
		const after = readFileSync(file(), "utf8").split("\n");
		expect(after.map((line) => line.length)).toEqual(before.map((line) => line.length));
		expect(after.filter((line, index) => line !== before[index])).toHaveLength(3);
		expect(ids()).toEqual(branch);
		expect(existsSync(join(dir, INBOX_DIR)) ? readdirSync(join(dir, INBOX_DIR)) : []).toEqual([]);
		// What pi holds and what it would read back are one and the same.
		const held = sent();
		reopen();
		expect(sent()).toBe(held);
		expect(session.buildSessionContext().messages.map((message) => message.role)).toEqual(["user", "assistant", "user", "assistant"]);
		expect(shownDiscussions(readLedger(dir), { runId: null, pending: new Set() }, false).discussions).toEqual([]);
	});

	it("does not take a look-alike the user typed", () => {
		turn([ask("d-1", "SECRET question")], () => answer("d-1", "SECRET answer"));
		said("[dev3] Discussion d-1, beside your earlier reply: my own words");
		remove("d-1");
		erase("d-1");
		expect(sent()).toContain("my own words");
	});
});

describe("a removed discussion beside topics", () => {
	it("keeps an answer given in a topic during the removed thread's turn", () => {
		const notice = ask("d1", "About the margin");
		log({ type: "topic-opened", at: now(), id: "d-topic", runId: "r0", toolCallId: "c0" });
		turn([notice], () => {
			answer("d1", "Margin answer");
			answer("d-topic", "Topic answer", "c-topic");
		});
		remove("d1");
		erase("d1");
		expect(sent()).toContain("Topic answer");
		expect(sent()).not.toContain("Margin answer");
	});
});

describe("folds that kept a copy", () => {
	it("cuts the thread out of a folded topic, keeps the topic, and never reads it back", () => {
		const first = said("Start the topic", "x".repeat(4_000));
		turn([ask("d-1", "SECRET question")], () => answer("d-1", "SECRET answer"));
		said("Next topic");
		const projected = () => session.buildSessionProjection().entries as never;
		const starts = session.getBranch().filter((entry) => entry.type === "message" && entry.message.role === "user").map((entry) => entry.id);
		const [, , asked] = starts;
		const plan = planTopicFold(projected(), [], { from: first, to: asked, done: "Planned it", keep: [asked] });
		if (plan.refused.length) throw new Error(plan.refused.join());
		for (const draft of plan.drafts) {
			if (draft.type === "custom") session.appendCustomEntry(draft.customType, draft.data);
			else session.appendContextEdit(draft.targetId, draft.replacement as never);
		}
		expect(sent()).toContain("SECRET question");
		remove("d-1");
		erase("d-1");
		expect(onDisk()).not.toContain("SECRET");
		expect(sent()).toContain("Planned it");
		expect(readFolded(projected(), [], asked)).toMatchObject({ kind: "refused", text: expect.stringContaining("the user removed") });
		expect(readFolded(projected(), [], `${first}/topic`)).toMatchObject({ text: expect.stringContaining(`[${asked}] the user removed`) });
	});
});

describe("a compaction", () => {
	type Handler = (event: object) => unknown;
	const load = () => {
		const handlers = new Map<string, Handler>();
		const refresh = vi.fn();
		void discussionCleanup({ buildSessionProjection: (branch: never) => SessionManager.inMemory("/work", undefined, [session.getHeader(), ...(branch as [])] as never).buildSessionProjection() } as never, dir, open(), refresh)({ on: (name: string, handler: Handler) => handlers.set(name, handler) } as never);
		return { fire: (name: string, event: object = {}) => handlers.get(name)?.(event), refresh };
	};
	/** What pi prepares: everything before `kept` is summarized. */
	const preparation = (kept: string) => {
		const branchEntries = session.getBranch();
		const entries = session.buildSessionProjection().entries;
		const at = entries.findIndex((entry) => entry.sourceEntry.id === kept);
		return { branchEntries, preparation: { firstKeptEntryId: kept, messagesToSummarize: entries.slice(0, at).flatMap((entry) => entry.messages), turnPrefixMessages: [], fileOps: { read: new Set(["secret.ts", "both.ts"]), written: new Set(), edited: new Set() } } };
	};
	const lookingUp = () => {
		said("Read it");
		agent(call("r1", "read", { path: "both.ts" }));
		result("r1", "read", "both");
		turn([ask("d-1", "SECRET question")], () => {
			agent(call("r2", "read", { path: "secret.ts" }), call("r3", "read", { path: "both.ts" }));
			result("r2", "read", "SECRET file");
			result("r3", "read", "both");
			answer("d-1", "SECRET answer");
		});
		const kept = said("Go on");
		remove("d-1");
		return kept;
	};

	it("asks for a summary without the thread, erases it once that is stored, and pi reads the context again", () => {
		const { fire, refresh } = load();
		const event = preparation(lookingUp());
		fire("session_before_compact", event);
		expect(JSON.stringify(event)).not.toContain("SECRET");
		expect(JSON.stringify(event.preparation.messagesToSummarize)).toContain("Plan the client");
		expect([...event.preparation.fileOps.read]).toEqual(["both.ts"]);
		expect(onDisk()).toContain("SECRET");
		fire("session_compact");
		expect(onDisk()).not.toContain("SECRET");
		expect(refresh).toHaveBeenCalledTimes(1);
	});

	it("erases nothing when the compaction failed", () => {
		const { fire, refresh } = load();
		fire("session_before_compact", preparation(lookingUp()));
		fire("session_compact_failed");
		fire("session_compact");
		expect(onDisk()).toContain("SECRET");
		expect(sent()).toContain("SECRET");
		expect(refresh).not.toHaveBeenCalled();
	});
});
