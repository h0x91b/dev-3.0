import { SessionManager } from "../../../../node_modules/@earendil-works/pi-coding-agent/dist/core/session-manager.js";
import { appendFileSync, existsSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { planTopicFold, readFolded } from "../context-edit";
import { discussionCleanup, removedDiscussionsOf } from "../discussion-cleanup";
import { eraseDiscussions, eraseLeftOver, hideRemovedWords, type OpenSession, REMOVED_NOTE } from "../discussion-erase";
import { discussionsView, discussionText, discussionThreads } from "../discussions";
import * as inbox from "../inbox";
import { enqueueInbox, fileNotice, INBOX_DIR, INBOX_LOG_FILE, readInboxLog } from "../inbox";
import { appendLedger, harnessSessionId, LEDGER_FILE, type LedgerRecord, readLedger } from "../ledger";
import { readHarnessUsage } from "../session-usage";
import { readHarnessTranscriptFile } from "../transcript";
import { withUserParts } from "../user-parts";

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
	return fileNotice(dir, notice, discussionText(thread, index), { kind: "discussion", id: thread.id, messageId: notice, entryId: "a1", quote: thread.anchor.quote, text: thread.messages[index].text }).text;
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
		expect(discussionsView(readLedger(dir), { runId: null, pending: new Set() })).toEqual([]);
	});

	it("keeps what the answer cost", async () => {
		turn([ask("d-1", "SECRET question")], () => answer("d-1", "SECRET answer"));
		const before = await readHarnessUsage(dir, harnessSessionId(TASK));
		remove("d-1");
		erase("d-1");
		expect(JSON.stringify(before)).toContain('"output":60');
		expect(await readHarnessUsage(dir, harnessSessionId(TASK))).toEqual({ ...before, replies: 1 });
	});

	it("changes nothing the second time, and finishes what a crash cut short", () => {
		turn([ask("d-1", "SECRET question")], () => answer("d-1", "SECRET answer"));
		remove("d-1");
		const ledger = readFileSync(join(dir, LEDGER_FILE));
		const messages = readFileSync(join(dir, INBOX_LOG_FILE));
		erase("d-1");
		const done = readFileSync(file(), "utf8");
		// The crash came after the session file and before the records.
		writeFileSync(join(dir, LEDGER_FILE), ledger);
		writeFileSync(join(dir, INBOX_LOG_FILE), messages);
		reopen();
		erase("d-1");
		erase("d-1");
		expect(readFileSync(file(), "utf8")).toBe(done);
		expect(onDisk()).not.toContain("SECRET");
	});

	it("blanks a line a crash tore, and leaves the ledger's last unfinished line to whoever writes it", () => {
		turn([ask("d-1", "SECRET question")], () => answer("d-1", "SECRET answer"));
		remove("d-1");
		appendFileSync(file(), '{"type":"message","id":"torn","message":{"content":"d-1 SECRET\n');
		appendFileSync(join(dir, LEDGER_FILE), '{"type":"steer","half":"d-1');
		reopen();
		erase("d-1");
		expect(readFileSync(file(), "utf8")).not.toContain("SECRET");
		expect(readFileSync(join(dir, LEDGER_FILE), "utf8")).toContain('"half":"d-1');
		reopen();
		expect(session.buildSessionContext().messages).toHaveLength(2);
	});

	it("takes only its own part of a message that carried several threads and other traffic", async () => {
		const one = ask("d-1", "SECRET one");
		const two = ask("d-2", "Keep two");
		const queued = enqueueInbox(dir, "Peer says hello", { origin: { kind: "agent-message" } as never });
		turn([one, two, queued.id], () => {
			agent(call("c1", "reply_in_discussion", { discussionId: "d-1", text: "SECRET a" }), call("c2", "reply_in_discussion", { discussionId: "d-2", text: "Kept a" }));
			result("c1", "reply_in_discussion", "shown d-1");
			result("c2", "reply_in_discussion", "shown d-2");
		}, { [queued.id]: queued.text });
		remove("d-1");
		erase("d-1");
		expect(onDisk()).not.toMatch(/SECRET|quote-d-1/);
		for (const kept of ["Keep two", "Kept a", "Peer says hello", "shown d-2"]) expect(sent()).toContain(kept);
		expect(sent()).not.toContain("shown d-1");
		// The stored prompt still splits into the parts it was sent as.
		const [, , mixed] = withUserParts((await readHarnessTranscriptFile(file())).messages, readLedger(dir), readInboxLog(dir));
		expect(mixed).toMatchObject({ role: "user", parts: [{ kind: "discussion", id: "d-1", removed: true, text: "" }, { kind: "discussion", id: "d-2", text: "Keep two" }, { kind: "agent-message" }] });
		remove("d-2");
		erase("d-2");
		expect(onDisk()).not.toMatch(/Keep two|Kept a/);
		expect(sent()).toContain("Peer says hello");
	});

	it("keeps the work a thread led to, with a neutral line where the request was", () => {
		turn([ask("d-1", "SECRET make it 60")], () => {
			agent(thinking("SECRET thought"), text("On it"), call("w1", "bash", { command: "sed -i s/30/60/ client.ts" }));
			result("w1", "bash", "done");
			answer("d-1", "SECRET changed");
			agent(text("The client waits 60 seconds now."));
		});
		remove("d-1");
		erase("d-1");
		expect(onDisk()).not.toContain("SECRET");
		expect(sent()).toContain(REMOVED_NOTE);
		for (const kept of ["sed -i s/30/60/ client.ts", "On it", "The client waits 60 seconds now."]) expect(sent()).toContain(kept);
		const messages = session.buildSessionContext().messages as unknown as { role: string; content: Block[]; toolCallId?: string }[];
		const calls = messages.flatMap((message) => (message.role === "assistant" ? message.content.filter((block) => block.type === "toolCall").map((block) => block.id) : []));
		expect(messages.flatMap((message) => message.toolCallId ?? [])).toEqual(calls);
	});

	it("takes a follow-up steered into another turn, and every round of the thread", () => {
		turn([ask("d-1", "SECRET first")], () => answer("d-1", "SECRET reply one"));
		const runId = `r${++runs}`;
		log({ type: "run-start", runId, at: now(), pid: 1, instance: "i" });
		user("Main work");
		agent(call("w1", "read", { path: "x.ts" }));
		result("w1", "read", "file body");
		const steer = ask("d-1", "SECRET steered follow-up");
		log({ type: "steer", runId, at: now(), inbox: steer });
		user(noticeTexts(steer));
		answer("d-1", "SECRET reply two", "c-2");
		agent(text("Main work done"));
		log({ type: "run-end", runId, at: now(), outcome: "settled", piVersion: "1.7.0" });
		remove("d-1");
		erase("d-1");
		expect(onDisk()).not.toContain("SECRET");
		for (const kept of ["Main work", "file body", "Main work done"]) expect(sent()).toContain(kept);
	});

	it("finds a message by its recorded length and hash when an older dev3 worded it differently", () => {
		const notice = ask("d-1", "SECRET question");
		const old = "[dev3] An older wording around SECRET question";
		fileNotice(dir, notice, old, { kind: "discussion", id: "d-1", messageId: notice, entryId: "a1", quote: "q", text: "SECRET question" });
		turn([notice], () => answer("d-1", "SECRET answer"), { [notice]: old });
		remove("d-1");
		erase("d-1");
		expect(onDisk()).not.toContain("SECRET");
	});

	it("does not take a look-alike the user typed", () => {
		turn([ask("d-1", "SECRET question")], () => answer("d-1", "SECRET answer"));
		said("[dev3] Discussion d-1, beside your earlier reply: my own words");
		remove("d-1");
		erase("d-1");
		expect(sent()).toContain("my own words");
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
		if ("refused" in plan) throw new Error(plan.refused.join());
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

describe("what the agent's context tools repeated", () => {
	it("cuts the thread's lines out of an earlier list and empties what was read back of it", () => {
		turn([ask("d-1", "SECRET question")], () => answer("d-1", "SECRET answer"));
		const asked = session.getBranch().filter((entry) => entry.type === "message" && entry.message.role === "user").map((entry) => entry.id)[1];
		said("List it");
		agent(call("l1", "context_list", {}), call("r1", "context_read", { id: asked }), call("b1", "bash", { command: "ls" }));
		tick();
		const list = `Finished turns:\n[aaaa1111] turn · 2 entries · Plan the client\n[${asked}] turn · 3 entries · SECRET question\nTotals`;
		session.appendMessage({ role: "toolResult", toolCallId: "l1", toolName: "context_list", content: [text(list)], details: { turns: [{ id: asked, preview: "SECRET question" }] }, isError: false, timestamp: Date.now() } as never);
		result("r1", "context_read", "reply: SECRET answer");
		result("b1", "bash", `[${asked}] stays: a command's own output`);
		remove("d-1");
		erase("d-1");
		expect(onDisk()).not.toContain("SECRET");
		for (const kept of ["[aaaa1111] turn · 2 entries · Plan the client", "Totals", "stays: a command's own output"]) expect(sent()).toContain(kept);
	});
});

describe("when it leaves", () => {
	it("does not read the message log, megabytes in an old chat, while no removed thread waits", () => {
		turn([ask("d-1", "a question")], () => answer("d-1", "an answer"));
		const read = vi.spyOn(inbox, "readInboxLog");
		eraseLeftOver(dir, open(), TASK);
		expect(hideRemovedWords(dir)("a question")).toBe("a question");
		expect(read).not.toHaveBeenCalled();
		remove("d-1");
		eraseLeftOver(dir, open(), TASK);
		expect(read).toHaveBeenCalled();
		read.mockRestore();
	});

	const removed = () => {
		turn([ask("d-1", "SECRET question")], () => answer("d-1", "SECRET answer"));
		said("Go on");
		remove("d-1");
	};

	it("waits while the model still has it: opening the chat again changes nothing", () => {
		removed();
		const before = readFileSync(file(), "utf8");
		reopen();
		eraseLeftOver(dir, open(), TASK);
		expect(readFileSync(file(), "utf8")).toBe(before);
	});

	it("finishes at the next open when a crash came after the compaction was stored, and not when it never was", () => {
		removed();
		log({ type: "discussions-left-out", at: now(), ids: ["d-1"] });
		reopen();
		eraseLeftOver(dir, open(), TASK);
		expect(onDisk()).toContain("SECRET");
		tick();
		session.appendCompaction("Summary", session.getLeafId() as string, 100);
		reopen();
		eraseLeftOver(dir, open(), TASK);
		expect(onDisk()).not.toContain("SECRET");
	});

	it("goes at the next open when the model does not have it: compacted before the click, or never sent", () => {
		turn([ask("d-1", "SECRET question")], () => answer("d-1", "SECRET answer"));
		const kept = said("Go on");
		tick();
		session.appendCompaction("Summary", kept, 100);
		ask("d-2", "SECRET unsent");
		remove("d-1");
		remove("d-2");
		const before = sent();
		eraseLeftOver(dir, open(), TASK);
		expect(onDisk()).not.toContain("SECRET");
		expect(sent()).toBe(before);
	});

	it("goes with a conversation the user started over, from that conversation's own file", () => {
		removed();
		const old = file();
		log({ type: "new-conversation", at: now(), generation: 1 });
		session = SessionManager.create("/work", dir, { id: harnessSessionId(TASK, readLedger(dir)) });
		said("Fresh start");
		expect(file()).not.toBe(old);
		eraseLeftOver(dir, open(), TASK);
		expect(onDisk()).not.toContain("SECRET");
		expect(onDisk()).toContain("Fresh start");
	});

	it("is not found by the search over old chats while it waits", () => {
		const one = ask("d-1", "SECRET question");
		const words = noticeTexts(one);
		turn([one], () => {});
		expect(hideRemovedWords(dir)(words)).toBe(words);
		remove("d-1");
		expect(hideRemovedWords(dir)(words)).toBe("");
		expect(hideRemovedWords(dir)(`Mine\n\n${words}`)).toBe("Mine");
	});

	it("lets the agent's own cleanup drop it whole, and tells what that frees", () => {
		removed();
		const discussions = removedDiscussionsOf(dir, open());
		const [listed, ...more] = discussions.list();
		expect(more).toEqual([]);
		expect(listed).toMatchObject({ id: "d-1", tokens: expect.any(Number) });
		expect(listed.tokens).toBeGreaterThan(50);
		discussions.drop(["d-1"]);
		expect(discussions.list()).toEqual([]);
		expect(onDisk()).not.toContain("SECRET");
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

	it("leaves a thread removed while the summary was being written to the next one", () => {
		const { fire } = load();
		const kept = lookingUp();
		turn([ask("d-2", "LATER question")], () => answer("d-2", "LATER answer"));
		fire("session_before_compact", preparation(kept));
		remove("d-2");
		fire("session_compact");
		expect(onDisk()).not.toContain("SECRET");
		expect(onDisk()).toContain("LATER");
	});
});
