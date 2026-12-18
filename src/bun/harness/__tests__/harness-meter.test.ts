import { describe, expect, it } from "vitest";
import { formatMeter, type MeterMessage, METER_CUSTOM_TYPE, meterAt, meterBase, meterExtension, withMeters } from "../meter";

const NO_BASE = { messages: 0, costUsd: 0, priced: false };
const user = (timestamp: number): MeterMessage => ({ role: "user", timestamp });
const reply = (timestamp: number, usage: { totalTokens?: number; cost?: number } = {}, stopReason = "toolUse"): MeterMessage => ({
	role: "assistant",
	timestamp,
	stopReason,
	usage: { totalTokens: usage.totalTokens, cost: { total: usage.cost } },
});
const toolResult = (timestamp: number, details?: unknown): MeterMessage => ({ role: "toolResult", timestamp, details });
const system: MeterMessage = { role: "system", timestamp: 0 };
const isLine = (message: { role: string }) => message.role === "custom";
const text = (message: unknown) => (message as { content: string }).content;

describe("meterAt", () => {
	it("counts messages and calls, and reads context from the last good reply before the call", () => {
		const context = [system, user(1), reply(2, { totalTokens: 1_000, cost: 0.01 }), toolResult(3), reply(4, { totalTokens: 0 }, "error"), toolResult(5)];
		expect(meterAt(context, context.length, NO_BASE, 128_000, true)).toEqual({ message: 1, call: 3, contextTokens: 1_000, contextWindow: 128_000, costUsd: 0.01 });
		expect(meterAt(context, 2, NO_BASE, 128_000, true)).toEqual({ message: 1, call: 1, contextTokens: null, contextWindow: 128_000, costUsd: null });
	});

	it("adds what compaction took out of view, and what a subagent spent (H9)", () => {
		const context = [system, user(10), reply(11, { cost: 0.5 }), toolResult(12, { usage: { cost: 0.25 } })];
		const base = { messages: 3, costUsd: 1, priced: true };
		expect(meterAt(context, context.length, base, null, true)).toMatchObject({ message: 4, call: 2, costUsd: 1.75 });
	});

	it("leaves out a subagent's spend that is not the user's bill: a subscription, or a model without prices (review 2665 W4)", () => {
		const spent = (usage: unknown) => meterAt([user(1), reply(2, { cost: 0.5 }), toolResult(3, { usage })], 3, NO_BASE, null, true).costUsd;
		expect(spent({ cost: 0.25, priced: true, billing: "api" })).toBe(0.75);
		expect(spent({ cost: 0.25, priced: true, billing: "subscription" })).toBe(0.5);
		expect(spent({ cost: 0.25, priced: false, billing: "api" })).toBe(0.5);
	});

	it("shows no cost on a subscription (review 2662 W3)", () => {
		expect(meterAt([user(1), reply(2, { cost: 0.4 })], 2, NO_BASE, null, false).costUsd).toBeNull();
	});
});

describe("meterBase", () => {
	it("sums only the branch messages the context no longer shows", () => {
		const branch = [user(1), reply(2, { cost: 0.1 }), user(3), reply(4, { cost: 0.2 })].map((message) => ({ type: "message", message }));
		expect(meterBase([{ type: "compaction" }, ...branch], [user(3), reply(4, { cost: 0.2 })])).toEqual({ messages: 1, costUsd: 0.1, priced: true });
	});
});

describe("withMeters", () => {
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
