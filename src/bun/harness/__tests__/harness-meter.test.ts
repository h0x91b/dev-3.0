import { describe, expect, it } from "vitest";
import { formatMeter, type MeterContext, meterExtension, METER_CUSTOM_TYPE, readMeter } from "../meter";

function ctx(entries: unknown[], usage?: { tokens: number | null; contextWindow: number }): MeterContext {
	return { sessionManager: { getBranch: () => entries as never }, getContextUsage: () => usage };
}

const user = { type: "message", message: { role: "user" } };
const reply = (total?: number) => ({ type: "message", message: { role: "assistant", usage: total === undefined ? undefined : { cost: { total } } } });

describe("readMeter", () => {
	it("counts the branch's user messages and sums what its replies cost", () => {
		const meter = readMeter(ctx([user, reply(0.01), { type: "compaction" }, user, reply(0.02), reply()], { tokens: 42_100, contextWindow: 400_000 }));
		expect(meter.turn).toBe(2);
		expect(meter.costUsd).toBeCloseTo(0.03);
		expect(meter).toMatchObject({ contextTokens: 42_100, contextWindow: 400_000 });
	});

	it("says null for a cost no model priced and for a context pi cannot measure", () => {
		expect(readMeter(ctx([user, reply(0)]))).toEqual({ turn: 1, contextTokens: null, contextWindow: null, costUsd: null });
		expect(readMeter(ctx([user], { tokens: null, contextWindow: 128_000 }))).toMatchObject({ contextTokens: null, contextWindow: 128_000 });
	});
});

describe("formatMeter", () => {
	it("writes one line in fixed words", () => {
		expect(formatMeter({ turn: 4, contextTokens: 42_100, contextWindow: 400_000, costUsd: 0.1234 })).toBe(
			"[dev3 meter] turn 4 · context 42.1k of 400k tokens (11%) · cost so far $0.123",
		);
		expect(formatMeter({ turn: 9, contextTokens: 1_250_000, contextWindow: 2_000_000, costUsd: 12.5 })).toBe(
			"[dev3 meter] turn 9 · context 1.3M of 2.0M tokens (63%) · cost so far $12.50",
		);
		expect(formatMeter({ turn: 1, contextTokens: null, contextWindow: 128_000, costUsd: null })).toBe("[dev3 meter] turn 1 · context unknown of 128k tokens");
		expect(formatMeter({ turn: 1, contextTokens: 10, contextWindow: null, costUsd: null })).toBe("[dev3 meter] turn 1");
	});
});

describe("meterExtension", () => {
	it("appends the meter as a hidden custom message to the call's messages only", () => {
		let handler: ((event: { messages: unknown[] }, context: MeterContext) => { messages: unknown[] } | undefined) | undefined;
		const factory = meterExtension(() => 7);
		factory({ on: (event: string, fn: typeof handler) => event === "context" && (handler = fn) } as never);
		const messages = [{ role: "user", content: "hi" }];
		const result = handler?.({ messages }, ctx([user], { tokens: 100, contextWindow: 1_000 }));
		expect(messages).toHaveLength(1);
		expect(result?.messages).toEqual([
			...messages,
			{ role: "custom", customType: METER_CUSTOM_TYPE, content: "[dev3 meter] turn 1 · context 100 of 1.0k tokens (10%)", display: false, timestamp: 7 },
		]);
	});
});
