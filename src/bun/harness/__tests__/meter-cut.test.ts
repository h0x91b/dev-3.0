import { describe, expect, it } from "vitest";
import type { CallCount } from "../context-projection";
import { METER_CUSTOM_TYPE, meterExtension, type MeterStamp, meterStamp, STAMP_ENTRY_TYPE } from "../meter";
import { type CutEntry, cutReplies, editedSinceRequest } from "../meter-cut";

type Sent = { role: string; customType?: string; content?: unknown; timestamp?: number };
type Handler = (event: { messages: unknown[] }, ctx: unknown) => Promise<{ messages: Sent[] }>;
const isStamp = (entry: CutEntry) => (entry as { customType?: string }).customType === STAMP_ENTRY_TYPE;

/** A session driven through the real meter handler, one request at a time. `stamps: false`: a build from before them. */
function session() {
	const branch: CutEntry[] = [];
	let clock = 0;
	let handler: Handler = async () => ({ messages: [] });
	const stamp = async (at: readonly unknown[], call?: CallCount) => {
		branch.push({ id: `s${branch.length}`, type: "custom", customType: STAMP_ENTRY_TYPE, data: meterStamp(at, Date.parse("2026-12-22T09:00:00") + ++clock * 1_000, 0, undefined, call) } as unknown as CutEntry);
	};
	const limits = () => ({ soft: 0.8, compactsAt: null });
	meterExtension({ subscriptions: () => new Set(), limits, before: limits, stamp })({ on: (_: string, fn: Handler) => (handler = fn), getAllTools: () => [] } as never);
	const push = (id: string, message: Record<string, unknown>) => (branch.push({ id, type: "message", message: { ...message, timestamp: ++clock } } as CutEntry), self);
	/** pi's projection: what a compaction kept, each entry as its newest edit leaves it. */
	const context = () => {
		const compaction = branch.filter((entry) => entry.type === "compaction").pop();
		const from = compaction ? branch.findIndex((entry) => entry.id === compaction.firstKeptEntryId) : 0;
		return branch.slice(from).flatMap((entry) => {
			if (entry.type !== "message" || !entry.message) return [];
			const edit = branch.filter((each) => each.type === "context_edit" && each.targetId === entry.id).pop();
			return edit ? (edit.replacement ? [{ ...entry.message, content: edit.replacement.content }] : []) : [entry.message];
		});
	};
	const self = {
		branch,
		user: (id: string, content = id) => push(id, { role: "user", content }),
		result: (id: string, content = `${id} output`) => push(id, { role: "toolResult", content }),
		reply: (id: string, extra: Record<string, unknown> = {}) => push(id, { role: "assistant", content: [{ type: "text", text: id }], provider: "p", model: "m", usage: { totalTokens: 1_000 }, ...extra }),
		edit: (targetId: string, content: string | null) => (branch.push({ id: `x${branch.length}`, type: "context_edit", targetId, replacement: content === null ? null : { content } }), self),
		compact: (firstKeptEntryId: string) => (branch.push({ id: `k${branch.length}`, type: "compaction", firstKeptEntryId }), self),
		request: async () => (await handler({ messages: context() }, { model: { provider: "p", id: "m", contextWindow: 100_000 }, sessionManager: { getBranch: () => [...branch] } })).messages,
		/** One step: the request, its reply, that reply's result. */
		step: async (n: number) => {
			const sent = await self.request();
			self.reply(`a${n}`).result(`r${n}`);
			return sent;
		},
		stamps: () => branch.filter(isStamp).map((entry) => (entry as unknown as { data: MeterStamp }).data),
	};
	return self;
}

/** A request in short: `|` for a harness line, else the message's own words. */
const shape = (messages: Sent[]) => messages.map(({ customType, content }) => (customType === METER_CUSTOM_TYPE ? "|" : typeof content === "string" ? content : (content as { text: string }[])[0].text));
const bytes = (messages: Sent[]) => messages.map((message) => JSON.stringify(message));

async function worked(steps = 4) {
	const self = session().user("u1");
	for (let n = 1; n <= steps; n++) await self.step(n);
	return self;
}

describe("which old meter lines a request leaves out", () => {
	it("leaves out those between the earliest entry a batch changed and the new request, whatever the order of its edits", async () => {
		const self = await worked();
		self.edit("r3", "short").edit("r2", "short");
		const first = await self.request();
		expect(shape(first)).toEqual(["u1", "|", "a1", "r1 output", "|", "a2", "short", "a3", "short", "a4", "r4 output", "|"]);
		// From there on it appends again, the line of the request after the edit included.
		self.reply("a5").result("r5");
		const second = await self.request();
		expect(bytes(second).slice(0, first.length)).toEqual(bytes(first));
		expect(shape(second).slice(first.length)).toEqual(["a5", "r5 output", "|"]);
		expect(self.stamps().filter((stamp) => stamp.cut)).toHaveLength(1);
	});

	it("takes the lines since an earlier cut with the next one", async () => {
		const self = await worked();
		await self.edit("r3", "short").step(5);
		await self.step(6);
		self.edit("r1", "short");
		expect(shape(await self.request())).toEqual(["u1", "|", "a1", "short", "a2", "r2 output", "a3", "short", "a4", "r4 output", "a5", "r5 output", "a6", "r6 output", "|"]);
	});

	it("drops the first line of a reply only with the reply, and never one before the edit", async () => {
		const self = await worked();
		self.edit("a4", null).edit("r4", null);
		expect(shape(await self.request())).toEqual(["u1", "|", "a1", "r1 output", "|", "a2", "r2 output", "|", "a3", "r3 output", "|"]);
	});

	it("leaves everything alone on an ordinary call, and when an edit changed nothing", async () => {
		const self = await worked();
		const before = await self.request();
		// The same words again, as a string or as blocks.
		self.edit("r2", "r2 output");
		expect(bytes(await self.request()).slice(0, -1)).toEqual(bytes(before).slice(0, -1));
		expect(self.stamps().some((stamp) => stamp.cut)).toBe(false);
	});

	it("never cuts for an edit an older build already sent: its lines were sent with it", async () => {
		const self = await worked();
		self.edit("r1", "short");
		await self.request();
		self.reply("a5").result("r5");
		self.branch.forEach((entry, index) => {
			if (isStamp(entry)) self.branch[index] = { ...entry, data: { ...(entry as unknown as { data: MeterStamp }).data, cut: undefined } } as CutEntry;
		});
		expect(shape(await self.request()).filter((part) => part === "|")).toHaveLength(6);
		// The same for a chat from before the stamps.
		const bare = self.branch.filter((entry) => !isStamp(entry));
		expect(editedSinceRequest(bare, isStamp)).toBeNull();
	});

	it("leaves out the same lines when the request fails and goes again, pi's omission of the failure being no edit", async () => {
		const self = await worked();
		self.edit("r2", "short");
		const failed = await self.request();
		self.reply("f1", { stopReason: "error", usage: {} }).edit("f1", null);
		const retried = await self.request();
		expect(bytes(retried).slice(0, -1)).toEqual(bytes(failed).slice(0, -1));
		expect(self.stamps().filter((stamp) => stamp.cut)).toHaveLength(1);
	});

	it("finds an edit committed as the turn was stopped on the next turn's first request", async () => {
		const self = await worked();
		self.edit("r2", "short").user("u2");
		expect(shape(await self.request())).toEqual(["u1", "|", "a1", "r1 output", "|", "a2", "short", "a3", "r3 output", "a4", "r4 output", "u2", "|"]);
	});

	it("ignores an edit of what a compaction took out, and keeps an earlier cut through one", async () => {
		const self = await worked();
		expect(editedSinceRequest([...self.branch, { id: "k", type: "compaction", firstKeptEntryId: "a3" }, { id: "x", type: "context_edit", targetId: "r1", replacement: null }], isStamp)).toBeNull();
		await self.edit("r2", "short").step(5);
		self.compact("a3");
		expect(shape(await self.request())).toEqual(["a3", "r3 output", "a4", "r4 output", "|", "a5", "r5 output", "|"]);
	});

	it("tells a line by where it stands, never by its words", async () => {
		const quote = "[dev3 meter] message 1 · call 1 · context 9 of 10 tokens (90%)";
		const self = session().user("u1");
		await self.step(1);
		self.user("u2", quote);
		await self.step(2);
		self.result("quoted", quote).edit("r1", "short");
		expect(shape(await self.request())).toEqual(["u1", "|", "a1", "short", quote, "a2", "r2 output", quote, "|"]);
	});

	it("says the date again once no line in the context has it", async () => {
		const self = await worked();
		const dated = () => self.stamps().map((stamp) => stamp.text.startsWith("time 2026-12-22 "));
		await self.edit("r2", "short").step(5);
		expect(dated()).toEqual([true, false, false, false, false]);
		await self.edit("u1", "folded").step(6);
		expect(dated().pop()).toBe(true);
		await self.step(7);
		expect(dated().pop()).toBe(false);
	});

	it("cuts nothing for an entry the branch no longer holds", () => {
		const branch: CutEntry[] = [{ id: "u1", type: "message", message: { role: "user" } }, { id: "a1", type: "message", message: { role: "assistant", timestamp: 1 } }, { id: "s", type: "custom" }];
		expect(cutReplies(branch, (entry) => (entry.id === "s" ? { from: "gone" } : null)).has("assistant:1")).toBe(false);
		expect(cutReplies(branch, (entry) => (entry.id === "s" ? { from: "u1" } : null)).has("assistant:1")).toBe(true);
	});
});
