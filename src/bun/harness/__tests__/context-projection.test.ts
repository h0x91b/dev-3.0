import { describe, expect, it } from "vitest";
import { type CallMade, chatTokens, countCall, measuredScales, type ProjectionEntry, standsTo, unseenEdits } from "../context-projection";
import { type CountedMessage, countModel, countRequest, messageKey, textTokens } from "../context-tokens";

const MODEL = countModel("gpt-5.6");
const KEY = "p/gpt-5.6";
const words = (count: number) => "word ".repeat(count);

/** A session on a provider that counts `density` times what dev3 counts, plus `overhead`; every reply reads its request exactly. */
function session({ density = 1, overhead = 0, modelKey = KEY, model = MODEL }: { density?: number; overhead?: number; modelKey?: string; model?: typeof MODEL } = {}) {
	const branch: ProjectionEntry[] = [];
	const sizes = new Map<string, number>();
	let clock = 0;
	const push = (message: Omit<CountedMessage, "usage"> & Record<string, unknown>, id = `e${clock + 1}`) => {
		branch.push({ id, type: "message", message: { ...message, timestamp: ++clock } } as ProjectionEntry);
		return self;
	};
	/** pi's projection: the newest edit of each entry applied, dropped ones left out. */
	const context = (): CountedMessage[] =>
		branch.flatMap((entry) => {
			if (entry.type !== "message" || !entry.message) return [];
			const edit = branch.filter((each) => each.type === "context_edit" && each.targetId === entry.id).pop();
			return edit ? (edit.replacement ? [{ ...entry.message, content: edit.replacement.content }] : []) : [entry.message];
		});
	const truth = () => Math.round(countRequest(context(), model).total * density + overhead);
	const call = (): CallMade => countCall(context(), branch, model, modelKey, (reply) => sizes.get(messageKey(reply)) ?? null);
	const self = {
		branch,
		context,
		truth,
		call,
		now: () => call().call.now,
		user: (text: string, id?: string) => push({ role: "user", content: text }, id),
		result: (text: string, id: string) => push({ role: "toolResult", content: text }, id),
		/** A reply to the request as it stands; `usage: false` reports none. */
		reply: (id: string, { text = "ok", usage = true, stopReason = "toolUse", from = modelKey, reasoning = 0 } = {}) => {
			const output = Math.round(textTokens(text, "gpt") * density) + 4 + reasoning;
			const input = truth();
			const { size } = call().call;
			const [provider, name] = from.split("/");
			push({ role: "assistant", content: [...(reasoning ? [{ type: "thinking", thinking: "" }] : []), { type: "text", text }], stopReason, provider, model: name, usage: usage ? { input, output, totalTokens: input + output, reasoning } : {} }, id);
			sizes.set(messageKey(branch[branch.length - 1].message as CountedMessage), size);
			return self;
		},
		edit: (targetId: string, text: string | null) => {
			branch.push({ id: `x${branch.length}`, type: "context_edit", targetId, replacement: text === null ? null : { content: text } });
			return self;
		},
		compact: () => (branch.push({ type: "compaction" }), self),
	};
	return self;
}

const filled = (options?: Parameters<typeof session>[0]) => session(options).user("Go").reply("a1").result(words(9_000), "r1").reply("a2").result(words(4_000), "r2").reply("a3").result("listed", "r3");

/** How many of the branch's messages two readings put a price on. */
const priced = (branch: readonly ProjectionEntry[], modelKey: string) => {
	const scales = measuredScales(branch, MODEL, modelKey);
	return branch.filter(({ message }) => message && scales.get(messageKey(message)) !== undefined).length;
};

describe("what the context holds right after an edit", () => {
	it("says nothing while there is no edit the provider has not counted", () => {
		const self = filled();
		expect(self.now()).toBeUndefined();
		expect(self.edit("r1", "read").now()).toBeDefined();
		expect(self.reply("a4").result("x", "r4").now()).toBeUndefined();
	});

	it.each([
		["counts as dev3 does", { density: 1, overhead: 0 }],
		["sees denser text", { density: 1.45, overhead: 0 }],
		["sees looser text", { density: 0.8, overhead: 0 }],
		["counts less than dev3 does for Russian, by 11 %", { density: 1 / 1.11, overhead: 1_500 }],
		["adds a lot no client sees", { density: 1, overhead: 25_000 }],
		["does both", { density: 1.3, overhead: 12_000 }],
	])("is within its own error on a provider that %s", (_, provider) => {
		for (const act of [(s: ReturnType<typeof session>) => s.edit("r1", "read, nothing left"), (s: ReturnType<typeof session>) => s.edit("r1", "read").edit("r2", "read"), (s: ReturnType<typeof session>) => s.edit("a1", null).edit("r1", null)]) {
			const self = filled(provider);
			act(self);
			const now = self.now() as { tokens: number; margin: number };
			expect(Math.abs(now.tokens - self.truth())).toBeLessThanOrEqual(now.margin);
			// Useful, not merely safe: a cost two readings measured needs no wide margin.
			expect(now.margin).toBeLessThan(1_500);
		}
	});

	it("takes a second edit of the same entry from its edited size, not from its first", () => {
		const self = filled().edit("r1", words(500)).reply("a4").result("ok", "r4").edit("r1", null);
		const now = self.now() as { tokens: number; margin: number };
		expect(Math.abs(now.tokens - self.truth())).toBeLessThanOrEqual(now.margin);
	});

	it("is the same when asked again, as a retry of the request does", () => {
		const self = filled().edit("r1", "read");
		const first = self.now();
		// pi keeps the failed attempt and omits it with an edit of its own.
		self.branch.push({ id: "bad", type: "message", message: { role: "assistant", timestamp: 90, content: "", stopReason: "error" } });
		self.edit("bad", null);
		expect(self.now()).toEqual(first);
	});

	it("does not take pi's omission of a failed attempt for an edit", () => {
		const self = filled();
		self.branch.push({ id: "bad", type: "message", message: { role: "assistant", timestamp: 90, content: "", stopReason: "error" } });
		self.edit("bad", null);
		expect(unseenEdits(self.branch).targets).toEqual([]);
		expect(self.now()).toBeUndefined();
	});

	it("keeps projecting while replies report no usage, from the last one that did", () => {
		const self = filled().edit("r1", "read").reply("a4", { usage: false }).result("ok", "r4");
		const now = self.now() as { tokens: number; margin: number };
		expect(Math.abs(now.tokens - self.truth())).toBeLessThanOrEqual(now.margin);
	});
});

describe("how big the chat is as a call goes out", () => {
	it("is the provider's last reading where dev3 counts less, and dev3's count or its projection where that is newer", () => {
		const { branch } = filled();
		const [reading] = branch.flatMap((entry) => (entry.message?.role === "assistant" ? [Number(entry.message.usage?.totalTokens)] : [])).slice(-1);
		expect(reading).toBeGreaterThan(1_000);
		expect(chatTokens(branch, { size: 10 })).toBe(reading);
		expect(chatTokens(branch, { size: reading + 5 })).toBe(reading + 5);
		expect(chatTokens(branch, { size: reading + 5, now: { tokens: 7, margin: 0 } })).toBe(7);
		expect(chatTokens([], { size: 10 })).toBe(10);
	});
});

describe("without a reading to start from", () => {
	const wide = (self: ReturnType<typeof session>) => {
		const { request, call } = self.call();
		expect(call.now).toEqual({ tokens: request.total, margin: Math.round(request.total * 0.2) + request.unsureReasoning });
	};

	it("after a model switch, a compaction, or an older build's calls: the count alone, with a wide error", () => {
		wide(session({ modelKey: "p/other" }).user("Go").reply("a1", { from: KEY }).result(words(3_000), "r1").reply("a2", { from: KEY }).edit("r1", "read"));
		wide(filled().compact().edit("r3", "l"));
		const older = filled().edit("r1", "read");
		const { call, request } = countCall(older.context(), older.branch, MODEL, KEY, () => null);
		expect(call.now?.margin).toBe(Math.round(request.total * 0.2));
	});

	it("does not price a message by another model's readings", () => {
		const self = filled();
		expect(priced(self.branch, KEY)).toBe(2);
		expect(priced(self.branch, "p/other")).toBe(0);
	});
});

describe("thinking an edit may take along (GPT-6.2 on)", () => {
	it("leaves it out of the estimate and puts it into the error", () => {
		const model = countModel("gpt-6.2");
		const self = session({ model, modelKey: "p/gpt-6.2" }).user("Go").reply("a1").result(words(6_000), "r1").reply("a2", { reasoning: 3_000 }).result("ok", "r2").edit("r1", "read");
		const now = self.now() as { tokens: number; margin: number };
		expect(now.margin).toBeGreaterThan(3_000);
		// Both what the provider keeps and what it drops are inside.
		for (const actual of [self.truth(), self.truth() - 3_000]) expect(Math.abs(now.tokens - actual)).toBeLessThanOrEqual(now.margin);
	});
});

describe("what two readings say a message costs", () => {
	it("is the growth between them over dev3's count", () => {
		const scales = measuredScales(filled({ density: 1.4 }).branch, MODEL, KEY);
		expect(scales.get("toolResult:3")).toBeCloseTo(1.4, 1);
	});

	it("is not measured across an edit or a small step", () => {
		const self = session().user("Go").reply("a1").result(words(3_000), "r1").edit("a1", null).reply("a2").result("tiny", "r2").reply("a3");
		expect(priced(self.branch, KEY)).toBe(0);
	});
});

describe("where an estimate stands to the target", () => {
	it("is past it only when its whole error is", () => {
		expect(standsTo({ tokens: 1_000, margin: 100 }, 800)).toBe("above");
		expect(standsTo({ tokens: 850, margin: 100 }, 800)).toBe("near");
		expect(standsTo({ tokens: 750, margin: 100 }, 800)).toBe("near");
		expect(standsTo({ tokens: 700, margin: 100 }, 800)).toBe("reached");
	});
});
