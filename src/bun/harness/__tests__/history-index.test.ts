import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import type { HistoryAnchor } from "../../../shared/harness-history";
import { FOLD_ENTRY_TYPE } from "../context-fold";
import { EDIT_ENTRY_TYPE } from "../edit";
import { _resetHistoryIndexes, findCardMessages, findUserMessage, readHistoryPage } from "../history-index";
import { QUESTION_NOTE_TYPE } from "../question-note";
import { readHarnessTranscriptFile } from "../transcript";
import { lineHasUserWords, userPartsReader } from "../user-parts";

/** Writes a session the way pi does: each entry the child of the one before it, unless a test says otherwise. */
class Session {
	readonly path = join(mkdtempSync(join(tmpdir(), "history-index-")), "s.jsonl");
	private lines: string[] = [JSON.stringify({ type: "session", version: 3, id: "s", cwd: "/wt" })];
	leaf: string | null = null;
	private n = 0;

	add(type: string, fields: object, id = `e${++this.n}`): string {
		this.lines.push(JSON.stringify({ type, id, parentId: this.leaf, timestamp: new Date(1_700_000_000_000 + this.lines.length * 1000).toISOString(), ...fields }));
		this.leaf = id;
		return id;
	}
	user = (text: string) => this.add("message", { message: { role: "user", content: text } });
	reply = (text: string, extra: object = {}) => this.add("message", { message: { role: "assistant", content: text ? [{ type: "text", text }] : [], stopReason: "stop", ...extra } });
	tool(name: string, result: string, isError = false): { call: string; result: string } {
		const toolCallId = `call-${this.lines.length}`;
		const call = this.add("message", { message: { role: "assistant", content: [{ type: "toolCall", id: toolCallId, name, arguments: { command: name } }], stopReason: "toolUse" } });
		return { call, result: this.add("message", { message: { role: "toolResult", toolCallId, toolName: name, content: [{ type: "text", text: result }], isError } }) };
	}
	lose(id: string): void {
		this.lines = this.lines.filter((line) => !line.includes(`"id":"${id}"`));
	}
	save(): this {
		writeFileSync(this.path, `${this.lines.join("\n")}\n`);
		return this;
	}
	/** Appends what was added since the last write, as pi does. */
	append(): void {
		appendFileSync(this.path, `${this.lines.splice(1).join("\n")}\n`);
	}
	saved(): this {
		this.save();
		this.lines.splice(1);
		return this;
	}
}

const ids = (messages: readonly HarnessTranscriptMessage[]) => messages.map((message) => message.id);
const page = async (session: Session, anchor: HistoryAnchor | "tail", limit: number) => {
	const read = await readHistoryPage(session.path, anchor, limit);
	if (!read) throw new Error("gone");
	return read;
};

async function walkBack(session: Session, limit: number): Promise<HarnessTranscriptMessage[]> {
	let read = await page(session, "tail", limit);
	const all = [...read.messages];
	while (read.hasOlder) {
		read = await page(session, { before: all[0].id }, limit);
		expect(read.messages.length).toBeGreaterThan(0);
		all.unshift(...read.messages);
	}
	return all;
}

async function walkForward(session: Session, first: string, limit: number): Promise<HarnessTranscriptMessage[]> {
	let read = await page(session, { around: first }, 1);
	const all = [...read.messages];
	while (read.hasNewer) {
		read = await page(session, { after: all[all.length - 1].id }, limit);
		expect(read.messages.length).toBeGreaterThan(0);
		all.push(...read.messages);
	}
	return all;
}

/** Everything a page edge could cut in two. */
function eventful(): Session {
	const s = new Session();
	s.add("model_change", { provider: "p", modelId: "m" });
	const first = s.user("first");
	const { result: long } = s.tool("bash", "a long log");
	s.reply("one");
	s.add("context_edit", { targetId: long, replacement: { content: [{ type: "text", text: "short log" }] } });
	const topic = s.user("a topic");
	const { call, result } = s.tool("read", "file");
	const answer = s.reply("topic done");
	s.reply("two");
	s.add("custom", { customType: FOLD_ENTRY_TYPE, data: { kind: "topic", from: topic, entries: [topic, call, result, answer], keep: [], done: "d", decided: "", open: "", userMessages: 1, freedTokens: 5 } });
	s.add("compaction", { summary: "so far", tokensBefore: 900 });
	s.add("custom", { customType: EDIT_ENTRY_TYPE, data: {} });
	s.add("thinking_level_change", { thinkingLevel: "high" });
	const edited = s.user("edited");
	s.tool("ask_user", "asked");
	s.reply("", { stopReason: "aborted" });
	s.user("an answer");
	s.add("custom_message", { customType: QUESTION_NOTE_TYPE, content: "", display: false, details: { kind: "answer", toolCallId: "call-9" } });
	const failed = s.reply("", { stopReason: "error", errorMessage: "overloaded" });
	s.add("context_edit", { targetId: failed, replacement: null });
	const dropped = s.reply("wordy");
	s.reply("three");
	s.add("context_edit", { targetId: dropped, replacement: null });
	s.add("custom", { customType: FOLD_ENTRY_TYPE, data: { kind: "block", target: edited, block: { n: 1, kind: "fenced", start: 0, end: 3, part: 0, lines: 1, chars: 3 }, summary: "x", freedTokens: 1 } });
	s.reply("", { stopReason: "aborted" });
	s.user("last");
	s.tool("bash", "end");
	expect(first).toBe("e2");
	return s.save();
}

beforeEach(() => _resetHistoryIndexes());

it("pages to the notice of an image the provider refused, as the tail shows it", async () => {
	const session = new Session();
	session.user("look");
	const notice = session.add("custom_message", { customType: "dev3-images-left-out", content: "dev3: left out", details: { attached: 1 } });
	session.reply("done");
	session.save();
	expect((await walkBack(session, 1)).map((message) => message.id)).toContain(notice);
});

describe("history pages", () => {
	it.each([1, 2, 3, 5, 50])("reads the same messages as one whole read, %i at a time in either direction", async (limit) => {
		const s = eventful();
		const whole = (await readHarnessTranscriptFile(s.path, 1000)).messages;
		expect(whole.length).toBeGreaterThan(14);
		expect(await walkBack(s, limit)).toEqual(whole);
		expect(await walkForward(s, whole[0].id, limit)).toEqual(whole);
	});

	it("carries what newer entries say about a message onto its page", async () => {
		const s = eventful();
		const [first, tool] = (await page(s, { around: "e2" }, 4)).messages;
		expect(first).toMatchObject({ id: "e2", text: "first" });
		expect(tool).toMatchObject({ blocks: [{ result: { text: "a long log", contextReplacement: "short log" } }] });
	});

	it("opens around any stored message, naming the row that stands for an entry that is never shown", async () => {
		const s = new Session();
		for (let n = 0; n < 40; n++) s.user(`q${n}`);
		const { call, result } = s.tool("bash", "out");
		for (let n = 0; n < 40; n++) s.user(`r${n}`);
		s.save();
		const deep = await page(s, { around: result }, 10);
		expect(deep).toMatchObject({ target: call, hasOlder: true, hasNewer: true });
		expect(deep.messages).toHaveLength(10);
		expect(await page(s, { around: "e1" }, 10)).toMatchObject({ target: "e1", hasOlder: false, hasNewer: true });
	});

	it("reaches messages from before a compaction, which stay on the branch", async () => {
		const s = new Session();
		const early = s.user("early");
		s.reply("ok");
		s.add("compaction", { summary: "s", tokensBefore: 10 });
		for (let n = 0; n < 30; n++) s.user(`q${n}`);
		s.save();
		const read = await page(s, { around: early }, 6);
		expect(read.target).toBe(early);
		expect(read.messages.map((message) => message.role)).toContain("compaction");
	});

	it("says it is gone for an unknown message and one an edit left behind", async () => {
		const s = new Session();
		const kept = s.user("kept");
		const left = s.user("before the edit");
		s.reply("answer");
		s.leaf = kept;
		s.user("after the edit");
		s.save();
		expect(await readHistoryPage(s.path, { around: "nope" }, 5)).toBeNull();
		expect(await readHistoryPage(s.path, { before: left }, 5)).toBeNull();
		expect(ids((await page(s, "tail", 5)).messages)).toEqual([kept, "e4"]);
	});

	it("follows what pi appends, onto another branch too, and waits for a line still being written", async () => {
		const s = new Session();
		const root = s.user("root");
		const old = s.user("old");
		s.saved();
		expect(await page(s, { after: old }, 5)).toEqual({ messages: [], hasOlder: true, hasNewer: false });
		const next = s.reply("next");
		s.append();
		expect(ids((await page(s, { after: old }, 5)).messages)).toEqual([next]);
		s.leaf = root;
		const branched = s.user("branched");
		s.append();
		expect(await readHistoryPage(s.path, { after: old }, 5)).toBeNull();
		expect(ids((await page(s, { after: root }, 5)).messages)).toEqual([branched]);
		const line = JSON.stringify({ type: "message", id: "torn", parentId: branched, timestamp: "t", message: { role: "user", content: "torn" } });
		appendFileSync(s.path, line.slice(0, 60));
		expect((await page(s, { after: branched }, 5)).messages).toEqual([]);
		appendFileSync(s.path, `${line.slice(60)}\n`);
		expect(ids((await page(s, { after: branched }, 5)).messages)).toEqual(["torn"]);
	});

	it("indexes again a file that was rewritten under it", async () => {
		const s = new Session();
		s.user("one");
		s.user("two");
		s.save();
		await page(s, "tail", 5);
		writeFileSync(s.path, `${JSON.stringify({ type: "session", version: 4, id: "s", cwd: "/somewhere/longer" })}\n${JSON.stringify({ type: "message", id: "new", parentId: null, timestamp: "t", message: { role: "user", content: "a rewritten and much longer message than before, so the size grew" } })}\n${JSON.stringify({ type: "message", id: "new2", parentId: "new", timestamp: "t", message: { role: "user", content: "and one more of them, longer again" } })}\n`);
		expect(ids((await page(s, "tail", 5)).messages)).toEqual(["new", "new2"]);
	});

	it.each([1, 2, 10])("shows what is stored before a lost entry, and marks where it is missing (pages of %i)", async (limit) => {
		const s = new Session();
		const early = s.user("early");
		const lost = s.reply("lost");
		const late = s.user("late");
		const last = s.reply("last");
		s.lose(lost);
		s.save();
		const all = await walkBack(s, limit);
		expect(ids(all)).toEqual([early, late, last]);
		expect(all.map((message) => !!message.gap)).toEqual([false, true, false]);
		expect(await walkForward(s, early, limit)).toEqual(all);
	});

	it("never joins a huge message with others, and shortens the bodies of a page past its budget", async () => {
		const s = new Session();
		s.user("small");
		const huge = s.user("x".repeat(1_500_000));
		s.user("after");
		s.save();
		const read = await page(s, { around: huge }, 10);
		expect(read.messages.length).toBeLessThanOrEqual(2);
		expect(await walkBack(s, 10)).toHaveLength(3);
	});

	it("reads an empty or header-only session as empty", async () => {
		const s = new Session().save();
		expect(await page(s, "tail", 5)).toEqual({ messages: [], hasOlder: false, hasNewer: false });
	});

	it("serves pages asked for at once", async () => {
		const s = new Session();
		for (let n = 1; n <= 300; n++) s.user(`q${n}`);
		s.save();
		const reads = await Promise.all([10, 100, 200, 290].map((n) => page(s, { around: `e${n}` }, 6)));
		expect(reads.map((read) => read.target)).toEqual(["e10", "e100", "e200", "e290"]);
	});
});

describe("the human's messages", () => {
	const find = (session: Session, anchor: { before: string } | { after: string }) => findUserMessage(session.path, anchor, (line) => lineHasUserWords(line, userPartsReader([], new Map())));
	const agentMessage = '<dev3-ai-message>\n<from-task><seq:7></from-task>\n<subject>report</subject>\n<message>\nDone.\n</message>\n</dev3-ai-message>';
	const answered = (s: Session, status: string) => {
		const call = s.add("message", { message: { role: "assistant", content: [{ type: "toolCall", id: `q-${status}`, name: "ask_user", arguments: { question: "Which?" } }], stopReason: "toolUse" } });
		s.add("message", { message: { role: "toolResult", toolCallId: `q-${status}`, toolName: "ask_user", content: [{ type: "text", text: `The user answered question q:\n\nThis one` }], details: { questionId: "q", status }, isError: false } });
		return call;
	};

	it("finds the nearest one each way past hundreds of agent rows, and says when none is left", async () => {
		const s = new Session();
		const first = s.user("first");
		const near = Array.from({ length: 300 }, () => [s.user(agentMessage), s.reply("noted")]).flat();
		const second = s.user("second");
		const last = s.reply("ok");
		s.save();
		expect(await find(s, { before: last })).toEqual({ target: second, more: true });
		expect(await find(s, { before: second })).toEqual({ target: first, more: false });
		expect(await find(s, { before: first })).toEqual({ target: null, more: false });
		expect(await find(s, { after: near[10] })).toEqual({ target: second, more: false });
		expect(await find(s, { after: second })).toEqual({ target: null, more: false });
		expect(await find(s, { after: "gone" })).toBeNull();
	});

	it("stops at the human's part of a mixed turn and at an answer, on the message that asked; not at an open question", async () => {
		const s = new Session();
		const start = s.reply("start");
		const mixed = s.user(`${agentMessage}\n\nand my own words`);
		answered(s, "pending");
		const asked = answered(s, "answered");
		const end = s.reply("end");
		s.save();
		expect(await find(s, { after: start })).toEqual({ target: mixed, more: true });
		expect(await find(s, { after: mixed })).toEqual({ target: asked, more: false });
		expect(await find(s, { after: asked })).toEqual({ target: null, more: false });
		expect(await find(s, { before: end })).toEqual({ target: asked, more: true });
	});

	it("leaves out a message an edit took off the branch", async () => {
		const s = new Session();
		const first = s.user("first");
		s.user("replaced");
		s.leaf = first;
		const end = s.reply("end");
		s.save();
		expect(await find(s, { before: end })).toEqual({ target: first, more: false });
	});
});

describe("cards for the user", () => {
	const card = (s: Session, offerId: string, toolName = "show_permission_requests") => {
		const call = s.add("message", { message: { role: "assistant", content: [{ type: "toolCall", id: `c-${offerId}`, name: toolName, arguments: {} }], stopReason: "toolUse" } });
		s.add("message", { message: { role: "toolResult", toolCallId: `c-${offerId}`, toolName, content: [{ type: "text", text: "shown" }], details: { offerId }, isError: false } });
		return call;
	};

	it("finds the message that shows each, however far back, and never one an edit took off the branch", async () => {
		const s = new Session();
		const permission = card(s, "p");
		const offer = card(s, "o", "offer_task_message");
		for (let n = 0; n < 300; n++) s.reply("noise");
		const leaf = s.leaf;
		card(s, "replaced");
		s.leaf = leaf;
		s.reply("end");
		s.save();
		const wanted = new Set(["p", "o", "replaced", "never"]);
		const expected = new Map([["o", offer], ["p", permission]]);
		expect(await findCardMessages(s.path, wanted)).toEqual(expected);
		expect(await findCardMessages(s.path, wanted)).toEqual(expected);
	});
});
