import { describe, expect, it } from "vitest";
import { formatMeter, type MeterMessage, METER_CUSTOM_TYPE, meterAt, meterCostRule, meterExtension, meterHidden, withMeters } from "../meter";

const NO_BASE: never[] = [];
const user = (timestamp: number): MeterMessage => ({ role: "user", timestamp });
const reply = (timestamp: number, usage: { totalTokens?: number; cost?: number } = {}, stopReason = "toolUse"): MeterMessage => ({
	role: "assistant",
	timestamp,
	stopReason,
	usage: { totalTokens: usage.totalTokens, cost: { total: usage.cost } },
});
const toolResult = (timestamp: number, details?: unknown, cost?: number): MeterMessage => ({ role: "toolResult", timestamp, details, ...(cost !== undefined ? { usage: { cost: { total: cost } } } : {}) });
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
		expect(meterAt(context, context.length, NO_BASE, 128_000, true)).toEqual({ message: 1, call: 3, contextTokens: 1_000, contextWindow: 128_000, costUsd: 0.01 });
		expect(meterAt(context, 2, NO_BASE, 128_000, true)).toEqual({ message: 1, call: 1, contextTokens: null, contextWindow: 128_000, costUsd: null });
	});

	it("adds what compaction took out of view, what a subagent spent on API prices (H9), and what a codemode call spent", () => {
		const context = [system, user(10), reply(11, { cost: 0.5 }), toolResult(12, { usage: { cost: 0.25 } }, 0.125), toolResult(13, { usage: { cost: 9, billing: "subscription" } }), toolResult(14, { usage: { cost: 9, priced: false } })];
		const hidden = [{ at: 1, user: true, costUsd: 0 }, { at: 1, user: true, costUsd: 1 }, { at: 1, user: true, costUsd: 0 }];
		expect(meterAt(context, context.length, hidden, null, true)).toMatchObject({ message: 4, call: 2, costUsd: 1.875 });
	});

	it("knows no context after a compaction until a reply newer than its summary (review 2662 D2)", () => {
		const context = [system, summary(50), user(10), reply(11, { totalTokens: 180_000 }), toolResult(12)];
		expect(meterAt(context, context.length, NO_BASE, 200_000, true).contextTokens).toBeNull();
		const next = [...context, reply(60, { totalTokens: 25_000 }), toolResult(61)];
		expect(meterAt(next, next.length, NO_BASE, 200_000, true).contextTokens).toBe(25_000);
	});

	it("shows no cost on a subscription (review 2662 W3)", () => {
		expect(meterAt([user(1), reply(2, { cost: 0.4 })], 2, NO_BASE, null, false).costUsd).toBeNull();
	});
});

describe("meterHidden", () => {
	it("places each message the context does not show before the shown message that followed it on the branch", () => {
		const branch = [...entries([user(1), reply(2, { cost: 0.1 }), user(3)]), { type: "compaction", usage: { cost: { total: 0.05 } } }, ...entries([reply(4, { cost: 0.2 }), reply(5, { cost: 0.3 }, "error")])];
		// After the compaction the context shows u3 and r4; the failed r5 is omitted, as pi's retry does.
		expect(meterHidden(branch, [summary(9), user(3), reply(4, { cost: 0.2 })])).toEqual([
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
		const requests = calls.map(({ context, branch }) => JSON.stringify(withMeters(context, meterHidden(branch, context), 128_000, true)));
		expect(prefixes(requests)).toEqual([false, true]);
		// The retry's own fresh meter already counts the failed attempt; nothing before it does.
		expect(requests[1].startsWith(requests[0].slice(0, requests[0].lastIndexOf('{"role":"custom"')))).toBe(true);
		const lines = withMeters(calls[2].context, meterHidden(calls[2].branch, calls[2].context), 128_000, true).filter(isLine).map(text);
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
		const requests = calls.map((context) => JSON.stringify(withMeters(context, NO_BASE, 128_000, true)));
		for (let index = 1; index < requests.length; index++) expect(requests[index].startsWith(requests[index - 1].slice(0, -1))).toBe(true);
		const last = withMeters(calls[2], NO_BASE, 128_000, true);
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
	it("re-creates the meters from context_with_system, with no cost for a subscription provider", () => {
		type Handler = (event: { messages: unknown[] }, ctx: unknown) => { messages: unknown[] } | undefined;
		const handlers = new Map<string, Handler>();
		meterExtension({ showCost: (provider) => provider !== "openai-codex" })({ on: (event: string, fn: Handler) => handlers.set(event, fn) } as never);
		expect([...handlers.keys()]).toEqual(["context_with_system"]);
		const messages = [system, user(1), reply(2, { totalTokens: 100, cost: 0.5 }), toolResult(3)];
		const run = (provider: string) =>
			handlers.get("context_with_system")?.({ messages }, { model: { provider, contextWindow: 1_000 }, sessionManager: { getBranch: () => [] } })?.messages ?? [];
		expect(messages).toHaveLength(4);
		const codex = run("openai-codex");
		expect(codex).toHaveLength(6);
		expect(codex[codex.length - 1]).toEqual({ role: "custom", customType: METER_CUSTOM_TYPE, content: "[dev3 meter] message 1 · call 2 · context 100 of 1.0k tokens (10%)", display: false, timestamp: 3 });
		const anthropic = run("anthropic");
		expect(text(anthropic[anthropic.length - 1])).toContain("cost so far $0.500");
	});
});

describe("meterCostRule (review 2662 N-a, N-b, N-d)", () => {
	it("hides the cost of a provider the account signs in to by subscription, and only that", async () => {
		const showCost = await meterCostRule(async () => [
			{ providerId: "anthropic", type: "oauth" },
			{ providerId: "openai-codex", type: "oauth" },
			{ providerId: "openrouter", type: "oauth" },
			{ providerId: "google", type: "api_key" },
		]);
		expect(["anthropic", "openai-codex", "openrouter", "google", "fake"].map(showCost)).toEqual([false, false, true, true, true]);
		expect(showCost(undefined)).toBe(true);
	});

	it("shows the cost instead of failing the turn when the credentials cannot be read", async () => {
		const showCost = await meterCostRule(async () => {
			throw new Error("auth.json unreadable");
		});
		expect(showCost("anthropic")).toBe(true);
	});
});
