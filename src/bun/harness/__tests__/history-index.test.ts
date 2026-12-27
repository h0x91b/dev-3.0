import { appendFileSync, mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { HarnessTranscriptMessage } from "../../../shared/harness-conversation";
import type { HistoryAnchor } from "../../../shared/harness-history";
import { FOLD_ENTRY_TYPE } from "../context-fold";
import { EDIT_ENTRY_TYPE } from "../edit";
import { _resetHistoryIndexes, readHistoryPage } from "../history-index";
import { QUESTION_NOTE_TYPE } from "../question-note";
import { readHarnessTranscriptFile } from "../transcript";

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

describe("history pages", () => {
	it.each([1, 3, 50])("reads the same messages as one whole read, %i at a time in either direction", async (limit) => {
		const s = eventful();
		const whole = (await readHarnessTranscriptFile(s.path, 1000)).messages;
		expect(whole.length).toBeGreaterThan(14);
		expect(await walkBack(s, limit)).toEqual(whole);
		expect(await walkForward(s, whole[0].id, limit)).toEqual(whole);
	});

	it("counts a page by messages with words, says how many lie past it, and opens at a place in the history", async () => {
		const s = new Session();
		const said: string[] = [];
		for (let turn = 0; turn < 30; turn++) {
			said.push(s.user(`ask ${turn}`));
			for (let call = 0; call < 5; call++) s.tool("bash", '{"type":"text"}');
			said.push(s.reply(`answer ${turn}`));
		}
		s.save();
		const TOTAL = 30 * 7;
		const tail = await page(s, "tail", 6);
		expect(ids(tail.messages).filter((id) => said.includes(id))).toEqual(said.slice(-6));
		expect(tail).toMatchObject({ older: TOTAL - tail.messages.length, newer: 0 });
		const middle = await page(s, { at: 70 }, 6);
		expect(middle.target).toBe(said[20]);
		expect(middle.older + middle.messages.length + middle.newer).toBe(TOTAL);
		expect(ids(middle.messages).indexOf(said[20])).toBe(70 - middle.older);
	});

	it.each([2])("shows what is stored before a lost entry, and marks where it is missing (pages of %i)", async (limit) => {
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
});

