import { describe, expect, it } from "vitest";
import { formatMeter, lastActive, type MeterMessage, METER_CUSTOM_TYPE, meterAt, meterExtension, meterHidden, meterStamp, resumedTurnStart, span, STAMP_ENTRY_TYPE, stampAtLines, subscriptionProviders, withMeters } from "../meter";
import type { MeterPricing } from "../meter";

const NO_BASE: never[] = [];
const PRICED: MeterPricing = { subscriptions: new Set(), subagentTool: "subagent" };
/** Every reply below runs on `fake` unless it says otherwise. */
const SUBSCRIPTION: MeterPricing = { subscriptions: new Set(["fake"]), subagentTool: "subagent" };
const user = (timestamp: number): MeterMessage => ({ role: "user", timestamp });
const reply = (timestamp: number, usage: { totalTokens?: number; cost?: number } = {}, stopReason = "toolUse", provider = "fake"): MeterMessage => ({
	role: "assistant",
	timestamp,
	stopReason,
	provider,
	usage: { totalTokens: usage.totalTokens, cost: { total: usage.cost } },
});
const toolResult = (timestamp: number, details?: unknown, cost?: number, toolName = "subagent"): MeterMessage => ({
	role: "toolResult",
	timestamp,
	toolName,
	details,
	...(cost !== undefined ? { usage: { cost: { total: cost } } } : {}),
});
const summary = (timestamp: number): MeterMessage => ({ role: "compactionSummary", timestamp });
const entries = (messages: MeterMessage[]) => messages.map((message) => ({ type: "message", message }));
/** Each request extends the one before byte for byte, but for its fresh meter, which the next call re-creates in place. */
const prefixes = (requests: string[]) => requests.slice(1).map((request, index) => request.startsWith(requests[index].slice(0, -1)));
const system: MeterMessage = { role: "system", timestamp: 0 };
const isLine = (message: { role: string }) => message.role === "custom";
const text = (message: unknown) => (message as { content: string }).content;

describe("meterAt", () => {
	it("counts messages and calls, and reads context from the last good reply before the call", () => {
		const context = [system, user(1), reply(2, { totalTokens: 1_000, cost: 0.01 }), toolResult(3), reply(4, { totalTokens: 0 }, "error"), toolResult(5)];
		expect(meterAt(context, context.length, NO_BASE, 128_000, PRICED)).toEqual({ message: 1, call: 3, contextTokens: 1_000, contextWindow: 128_000, costUsd: 0.01 });
		expect(meterAt(context, 2, NO_BASE, 128_000, PRICED)).toEqual({ message: 1, call: 1, contextTokens: null, contextWindow: 128_000, costUsd: null });
	});

	it("adds what compaction took out of view, what a subagent spent on API prices (H9), and what a codemode call spent", () => {
		const context = [system, user(10), reply(11, { cost: 0.5 }), toolResult(12, { usage: { cost: 0.25 } }, 0.125), toolResult(13, { usage: { cost: 9, billing: "subscription" } }), toolResult(14, { usage: { cost: 9, priced: false } })];
		const hidden = [{ at: 1, user: true, costUsd: 0 }, { at: 1, user: true, costUsd: 1 }, { at: 1, user: true, costUsd: 0 }];
		expect(meterAt(context, context.length, hidden, null, PRICED)).toMatchObject({ message: 4, call: 2, costUsd: 1.875 });
	});

	it("knows no context after a compaction until a reply newer than its summary (review 2662 D2)", () => {
		const context = [system, summary(50), user(10), reply(11, { totalTokens: 180_000 }), toolResult(12)];
		expect(meterAt(context, context.length, NO_BASE, 200_000, PRICED).contextTokens).toBeNull();
		const next = [...context, reply(60, { totalTokens: 25_000 }), toolResult(61)];
		expect(meterAt(next, next.length, NO_BASE, 200_000, PRICED).contextTokens).toBe(25_000);
	});

	it("leaves out a subagent's spend that is not the user's bill: a subscription, or a model without prices (review 2665 W4)", () => {
		const spent = (usage: unknown) => meterAt([user(1), reply(2, { cost: 0.5 }), toolResult(3, { usage })], 3, NO_BASE, null, PRICED).costUsd;
		expect(spent({ cost: 0.25, priced: true, billing: "api" })).toBe(0.75);
		expect(spent({ cost: 0.25, priced: true, billing: "subscription" })).toBe(0.5);
		expect(spent({ cost: 0.25, priced: false, billing: "api" })).toBe(0.5);
	});

	it("shows no cost on a subscription (review 2662 W3)", () => {
		expect(meterAt([user(1), reply(2, { cost: 0.4 })], 2, NO_BASE, null, SUBSCRIPTION).costUsd).toBeNull();
	});

	it("shows what an API-key subagent spent under a subscription parent, and nothing else (review 2665 D6)", () => {
		const context = [user(1), reply(2, { cost: 0.4 }), toolResult(3, { usage: { cost: 0.25, priced: true, billing: "api" } }, 0.5), toolResult(4, { usage: { cost: 9, priced: true } })];
		expect(meterAt(context, context.length, [{ at: 1, user: false, costUsd: 0.1 }], null, SUBSCRIPTION).costUsd).toBe(0.35);
		expect(meterHidden([...entries(context.slice(0, 2)), { type: "compaction", usage: { cost: { total: 0.3 } } }, ...entries(context.slice(2))], context, SUBSCRIPTION)).toEqual([]);
	});

	it("reads a subagent's spend from dev3's own subagent tool only (review 2665 D7)", () => {
		const usage = { usage: { cost: 0.25, priced: true, billing: "api" } };
		const spent = (message: MeterMessage, pricing = PRICED) => meterAt([user(1), message], 2, NO_BASE, null, pricing).costUsd;
		expect(spent(toolResult(2, usage))).toBe(0.25);
		expect(spent(toolResult(2, usage, undefined, "mcp_lookup"))).toBeNull();
		expect(spent(toolResult(2, usage), { subscriptions: new Set(), subagentTool: null })).toBeNull();
	});
});

describe("a model switch (review 2671 W1)", () => {
	it("judges each spend by its own provider, so switching between a subscription and an API key moves no past line", () => {
		const pricing: MeterPricing = { subscriptions: new Set(["openai-codex"]), subagentTool: "subagent" };
		const codex = (timestamp: number, cost: number) => reply(timestamp, { totalTokens: 100, cost }, "toolUse", "openai-codex");
		const keyed = (timestamp: number, cost: number) => reply(timestamp, { totalTokens: 100, cost }, "toolUse", "anthropic");
		// Codex on a subscription, then an API-key model, then back; the codemode spend follows the reply that called it.
		const steps = [
			[user(1), codex(2, 3), toolResult(3, undefined, 1)],
			[user(4), keyed(5, 0.25), toolResult(6, undefined, 0.125)],
			[user(7), codex(8, 5), toolResult(9)],
		];
		const calls = steps.map((_, index) => [system, ...steps.slice(0, index + 1).flat()]);
		// A new user message follows the fresh meter, so each request keeps the one before it but for that line.
		const requests = calls.map((context) => withMeters(context, NO_BASE, 128_000, pricing).map((message) => JSON.stringify(message)));
		expect(requests.slice(1).map((request, index) => requests[index].slice(0, -1).every((message, at) => request[at] === message))).toEqual([true, true]);
		const last = withMeters(calls[2], NO_BASE, 128_000, pricing).filter(isLine).map(text);
		expect(last).toEqual([
			"[dev3 meter] message 1 · call 1 · context unknown of 128k tokens",
			"[dev3 meter] message 2 · call 1 · context 100 of 128k tokens (0%)",
			"[dev3 meter] message 3 · call 1 · context 100 of 128k tokens (0%) · cost so far $0.375",
			"[dev3 meter] message 3 · call 2 · context 100 of 128k tokens (0%) · cost so far $0.375",
		]);
	});

	it("judges a compaction by the reply before it and a `usage` entry by its own provider", () => {
		const pricing: MeterPricing = { subscriptions: new Set(["openai-codex"]), subagentTool: "subagent" };
		const branch = [
			...entries([user(1), reply(2, { cost: 1 }, "stop", "openai-codex")]),
			{ type: "compaction", usage: { cost: { total: 0.5 } } },
			{ type: "usage", provider: "anthropic", usage: { cost: { total: 0.25 } } },
			...entries([user(3), reply(4, { cost: 0.125 }, "stop", "anthropic")]),
			{ type: "branch_summary", usage: { cost: { total: 2 } } },
		];
		expect(meterHidden(branch, [summary(9), user(3)], pricing).map((entry) => entry.costUsd)).toEqual([0, 0.25, 0.125, 2]);
	});
});

describe("meterHidden", () => {
	it("places each message the context does not show before the shown message that followed it on the branch", () => {
		const branch = [...entries([user(1), reply(2, { cost: 0.1 }), user(3)]), { type: "compaction", usage: { cost: { total: 0.05 } } }, ...entries([reply(4, { cost: 0.2 }), reply(5, { cost: 0.3 }, "error")])];
		// After the compaction the context shows u3 and r4; the failed r5 is omitted, as pi's retry does.
		expect(meterHidden(branch, [summary(9), user(3), reply(4, { cost: 0.2 })], PRICED)).toEqual([
			{ at: 1, user: true, costUsd: 0 },
			{ at: 1, user: false, costUsd: 0.1 },
			{ at: 2, user: false, costUsd: 0.05 },
			{ at: 3, user: false, costUsd: 0.3 },
		]);
	});
});

describe("withMeters", () => {
	it("stays a prefix when a failed reply that cost money is omitted for a retry: no earlier meter moves (review 2662 D1)", () => {
		const failed = reply(4, { totalTokens: 700, cost: 0.4 }, "error");
		const shown = [system, user(1), reply(2, { totalTokens: 500, cost: 0.01 }), toolResult(3)];
		const retried = reply(5, { totalTokens: 800, cost: 0.02 });
		const calls = [
			{ context: shown, branch: entries(shown.slice(1)) },
			// pi hides the failed attempt with appendContextEdit(target, null) and calls again.
			{ context: shown, branch: entries([...shown.slice(1), failed]) },
			{ context: [...shown, retried, toolResult(6)], branch: entries([...shown.slice(1), failed, retried, toolResult(6)]) },
		];
		const requests = calls.map(({ context, branch }) => JSON.stringify(withMeters(context, meterHidden(branch, context, PRICED), 128_000, PRICED)));
		expect(prefixes(requests)).toEqual([false, true]);
		// The retry's own fresh meter already counts the failed attempt; nothing before it does.
		expect(requests[1].startsWith(requests[0].slice(0, requests[0].lastIndexOf('{"role":"custom"')))).toBe(true);
		const lines = withMeters(calls[2].context, meterHidden(calls[2].branch, calls[2].context, PRICED), 128_000, PRICED).filter(isLine).map(text);
		expect(lines).toEqual([
			"[dev3 meter] message 1 · call 1 · context unknown of 128k tokens",
			"[dev3 meter] message 1 · call 2 · context 500 of 128k tokens (0%) · cost so far $0.410",
			"[dev3 meter] message 1 · call 3 · context 800 of 128k tokens (1%) · cost so far $0.430",
		]);
	});

	it("keeps every request a byte-for-byte prefix of the next: past meters re-created in place, the fresh one last (review 2662 B1)", () => {
		const calls = [
			[system, user(1)],
			[system, user(1), reply(2, { totalTokens: 500, cost: 0.01 }), toolResult(3)],
			[system, user(1), reply(2, { totalTokens: 500, cost: 0.01 }), toolResult(3), reply(4, { totalTokens: 900, cost: 0.02 }, "stop"), user(5)],
		];
		const requests = calls.map((context) => JSON.stringify(withMeters(context, NO_BASE, 128_000, PRICED)));
		for (let index = 1; index < requests.length; index++) expect(requests[index].startsWith(requests[index - 1].slice(0, -1))).toBe(true);
		const last = withMeters(calls[2], NO_BASE, 128_000, PRICED);
		expect(last.filter(isLine).map(text)).toEqual([
			"[dev3 meter] message 1 · call 1 · context unknown of 128k tokens",
			"[dev3 meter] message 1 · call 2 · context 500 of 128k tokens (0%) · cost so far $0.010",
			"[dev3 meter] message 2 · call 1 · context 900 of 128k tokens (1%) · cost so far $0.030",
		]);
		expect(isLine(last[last.length - 1])).toBe(true);
		// A line takes the timestamp of what precedes it, never the clock.
		expect(last.filter(isLine).map((line) => line.timestamp)).toEqual([1, 3, 5]);
	});
});

describe("formatMeter", () => {
	it("writes one line in fixed words", () => {
		expect(formatMeter({ message: 4, call: 12, contextTokens: 42_100, contextWindow: 400_000, costUsd: 0.1234 })).toBe(
			"[dev3 meter] message 4 · call 12 · context 42.1k of 400k tokens (11%) · cost so far $0.123",
		);
		expect(formatMeter({ message: 9, call: 1, contextTokens: 1_250_000, contextWindow: 2_000_000, costUsd: 12.5 })).toBe(
			"[dev3 meter] message 9 · call 1 · context 1.3M of 2.0M tokens (63%) · cost so far $12.50",
		);
		expect(formatMeter({ message: 1, call: 1, contextTokens: null, contextWindow: 128_000, costUsd: null })).toBe("[dev3 meter] message 1 · call 1 · context unknown of 128k tokens");
		expect(formatMeter({ message: 1, call: 1, contextTokens: 10, contextWindow: null, costUsd: null })).toBe("[dev3 meter] message 1 · call 1");
	});

	it("rounds up to the next unit instead of writing 1000k (review 2662 N5)", () => {
		expect(formatMeter({ message: 1, call: 1, contextTokens: 999_950, contextWindow: 1_000_000, costUsd: null })).toContain("context 1.0M of 1.0M tokens");
	});
});

describe("meterExtension", () => {
	it("re-creates the meters from context_with_system, with no cost for a subscription provider", async () => {
		type Handler = (event: { messages: unknown[] }, ctx: unknown) => Promise<{ messages: unknown[] }>;
		const handlers = new Map<string, Handler>();
		meterExtension({ subscriptions: () => new Set(["openai-codex"]) })({ on: (event: string, fn: Handler) => handlers.set(event, fn), getAllTools: () => [] } as never);
		expect([...handlers.keys()]).toEqual(["context_with_system"]);
		const run = async (provider: string) => {
			const messages = [system, user(1), reply(2, { totalTokens: 100, cost: 0.5 }, "toolUse", provider), toolResult(3)];
			const out = (await handlers.get("context_with_system")?.({ messages }, { model: { provider, contextWindow: 1_000 }, sessionManager: { getBranch: () => [] } }))?.messages ?? [];
			expect(messages).toHaveLength(4);
			return out;
		};
		const codex = await run("openai-codex");
		expect(codex).toHaveLength(6);
		expect(codex[codex.length - 1]).toEqual({ role: "custom", customType: METER_CUSTOM_TYPE, content: "[dev3 meter] message 1 · call 2 · context 100 of 1.0k tokens (10%)", display: false, timestamp: 3 });
		const anthropic = await run("anthropic");
		expect(text(anthropic[anthropic.length - 1])).toContain("cost so far $0.500");
	});

	it("counts a subagent's spend only while dev3's own extension holds the subagent tool (review 2665 D7)", async () => {
		type Handler = (event: { messages: unknown[] }, ctx: unknown) => Promise<{ messages: unknown[] }>;
		const meter = async (path: string) => {
			let handler: Handler | undefined;
			meterExtension({ subscriptions: () => new Set(["fake"]) })({ on: (_: string, fn: Handler) => (handler = fn), getAllTools: () => [{ name: "subagent", sourceInfo: { path } }] } as never);
			const messages = [user(1), reply(2), toolResult(3, { usage: { cost: 0.25, priced: true, billing: "api" } })];
			const out = (await handler?.({ messages }, { model: { provider: "openai-codex", contextWindow: 0 }, sessionManager: { getBranch: () => [] } }))?.messages ?? [];
			return text(out[out.length - 1]);
		};
		expect(await meter("<inline:dev3-subagent>")).toBe("[dev3 meter] message 1 · call 2 · cost so far $0.250");
		expect(await meter("/extensions/look-alike.ts")).toBe("[dev3 meter] message 1 · call 2");
	});
});

describe("the stamp of a call", () => {
	const at = (text: string) => new Date(text).getTime();
	const stamped = (now: number, turnAt = now, idle?: number | null, branch: unknown[] = []) => ({ type: "custom", customType: STAMP_ENTRY_TYPE, data: meterStamp(branch, now, turnAt, idle) });

	it("writes spans and the user's last activity short", () => {
		expect([0, 14_900, 134_000, 3_900_000, -5].map(span)).toEqual(["0s", "14s", "2m14s", "1h05m", "0s"]);
		expect([0, 59, 60, 2_220, 3_600, 90_000, 200_000, null].map(lastActive)).toEqual(["now", "now", "1m ago", "37m ago", "1h ago", "25h ago", "2d ago", "unknown"]);
	});

	it("says the user's local time without an offset, and the date only on a chat's first call and a new local day", () => {
		const first = stamped(at("2026-12-22T23:59:50"));
		const answered = [first, { type: "message", message: reply(1) }];
		expect(first.data.text).toBe("time 2026-12-22 23:59:50 · turn 0s");
		expect(meterStamp(answered, at("2026-12-22T23:59:59"), at("2026-12-22T23:59:50")).text).toBe("time 23:59:59 · turn 9s");
		expect(meterStamp(answered, at("2026-12-23T00:00:00"), at("2026-12-22T23:59:50"), 5).text).toBe("time 2026-12-23 00:00:00 · turn 10s · user last active now");
		// A failed first call took its line, and the date, out of the context: its retry says it again.
		expect(meterStamp([first, { type: "message", message: reply(1, {}, "error") }], at("2026-12-22T23:59:55"), at("2026-12-22T23:59:50")).text).toBe("time 2026-12-22 23:59:55 · turn 5s");
	});

	it("keeps each sent line's own words and cost: an unstamped one its cost, a stamped one its time in whatever timezone it was made", () => {
		const context = [user(1), reply(2, { cost: 0.01 }), toolResult(3), reply(4, { cost: 0.01 }), toolResult(5)];
		const old = [...entries(context.slice(0, 4))];
		const zone = process.env.TZ;
		try {
			process.env.TZ = "Asia/Tokyo";
			const branch = [...old, ...entries([context[4]]), stamped(at("2026-12-22T10:00:00Z"))];
			const lines = (all: MeterMessage[], entriesOf: unknown[]) => withMeters(all, [], null, PRICED, null, undefined, stampAtLines(entriesOf as never, all)).filter(isLine).map(text);
			const sent = lines(context, branch);
			expect(sent).toEqual(["[dev3 meter] message 1 · call 1", "[dev3 meter] message 1 · call 2 · cost so far $0.010", "[dev3 meter] message 1 · call 3 · time 2026-12-22 19:00:00 · turn 0s"]);
			process.env.TZ = "America/New_York";
			const next = [...context, reply(6), toolResult(7)];
			const later = [...branch, ...entries(next.slice(5)), stamped(at("2026-12-22T10:00:09Z"), at("2026-12-22T10:00:00Z"), undefined, [])];
			expect(lines(next, later).slice(0, 3)).toEqual(sent);
			expect(lines(next, later)[3]).toContain("05:00:09 · turn 9s");
			// The agent dropped a reply: the line of the next one is still its own, not the dropped one's.
			expect(lines([context[0], ...next.slice(5)], later)[0]).toContain("time 2026-12-22 19:00:00");
		} finally {
			if (zone === undefined) delete process.env.TZ;
			else process.env.TZ = zone;
		}
	});

	it("counts a turn that goes on without a new prompt from its own start", () => {
		const branch = [stamped(500, 100), { type: "message", id: "u2", message: user(1_000) }];
		// A planned restart: the newest stamp is this turn's.
		expect(resumedTurnStart([...branch, stamped(1_500, 990)], undefined, 9_000)).toBe(990);
		// A retry of a prompt no call answered yet: the message itself, never the turn before it.
		expect(resumedTurnStart(branch, "u2", 9_000)).toBe(1_000);
		expect(resumedTurnStart([...branch, stamped(1_500, 990)], "u2", 9_000)).toBe(990);
		// A chat from before the stamps, and an empty one.
		expect(resumedTurnStart(branch.slice(1), undefined, 9_000)).toBe(1_000);
		expect(resumedTurnStart([], undefined, 9_000)).toBe(9_000);
	});
});

describe("subscriptionProviders (review 2662 N-a, N-b)", () => {
	it("names the providers the account signs in to by subscription, and only those", async () => {
		const subscriptions = await subscriptionProviders(async () => [
			{ providerId: "anthropic", type: "oauth" },
			{ providerId: "openai-codex", type: "oauth" },
			{ providerId: "openrouter", type: "oauth" },
			{ providerId: "google", type: "api_key" },
		]);
		expect([...subscriptions].sort()).toEqual(["anthropic", "openai-codex"]);
	});

	it("names none instead of failing the turn when the credentials cannot be read", async () => {
		const subscriptions = await subscriptionProviders(async () => {
			throw new Error("auth.json unreadable");
		});
		expect(subscriptions.size).toBe(0);
	});
});
