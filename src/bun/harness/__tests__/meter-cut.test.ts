import { describe, expect, it } from "vitest";
import type { CallCount } from "../context-projection";
import { METER_CUSTOM_TYPE, meterExtension, type MeterStamp, meterStamp, STAMP_ENTRY_TYPE } from "../meter";
import { type CutEntry, editedSinceRequest } from "../meter-cut";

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
});
