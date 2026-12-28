import { describe, expect, it } from "vitest";
import { briefLine, type MeterMessage, meterAt, meterStamp, STAMP_ENTRY_TYPE, withMeters } from "../meter";
import type { MeterPricing } from "../meter";

const NO_BASE: never[] = [];
const PRICED: MeterPricing = { subscriptions: new Set(), subagentTool: "subagent" };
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
const system: MeterMessage = { role: "system", timestamp: 0 };
const isLine = (message: { role: string }) => message.role === "custom";
const text = (message: unknown) => (message as { content: string }).content;

describe("meterAt", () => {
	it("leaves out a subagent's spend that is not the user's bill: a subscription, or a model without prices (review 2665 W4)", () => {
		const spent = (usage: unknown) => meterAt([user(1), reply(2, { cost: 0.5 }), toolResult(3, { usage })], 3, NO_BASE, null, PRICED).costUsd;
		expect(spent({ cost: 0.25, priced: true, billing: "api" })).toBe(0.75);
		expect(spent({ cost: 0.25, priced: true, billing: "subscription" })).toBe(0.5);
		expect(spent({ cost: 0.25, priced: false, billing: "api" })).toBe(0.5);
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
			"[dev3 meter] message 2 · call 1 · context 100 of 128k tokens",
			"[dev3 meter] message 3 · call 1 · context 100 of 128k tokens · cost so far $0.375",
			"[dev3 meter] message 3 · call 2 · context 100 of 128k tokens · cost so far $0.375",
		]);
	});
});

describe("withMeters", () => {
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
			"[dev3 meter] message 1 · call 2 · context 500 of 128k tokens · cost so far $0.010",
			"[dev3 meter] message 2 · call 1 · context 900 of 128k tokens · cost so far $0.030",
		]);
		expect(isLine(last[last.length - 1])).toBe(true);
		// A line takes the timestamp of what precedes it, never the clock.
		expect(last.filter(isLine).map((line) => line.timestamp)).toEqual([1, 3, 5]);
	});
});

describe("when a call's line repeats the user's standing wishes", () => {
	it("does at a turn's start and whenever the turn's own whole line is gone or the user wrote, not on every tool call", () => {
		const branch: object[] = [];
		let clock = 0;
		const says = (role: string, content = "", stopReason = "toolUse") => branch.push({ type: "message", id: `m${++clock}`, message: { role, content, timestamp: clock, stopReason } });
		/** One call of the turn begun at `turnAt`: whether its line is the short one. */
		const call = (turnAt: number, stopReason?: string) => {
			const brief = briefLine(branch, turnAt);
			branch.push({ type: "custom", customType: STAMP_ENTRY_TYPE, data: meterStamp([...branch], ++clock, turnAt) });
			says("assistant", "", stopReason);
			return brief;
		};
		says("user", "fix it");
		expect([call(1, "error"), call(1), call(1)]).toEqual([false, false, true]);
		says("user", "<dev3-ai-message>\nstatus");
		says("user", "[dev3] Background command cmd-1 ended");
		expect(call(1)).toBe(true);
		says("user", "no, the other file");
		expect([call(1), call(1)]).toEqual([false, true]);
		says("user", "[dev3] The user answered your question q-1");
		expect([call(1), call(1)]).toEqual([false, true]);
		branch.push({ type: "compaction", id: "k1" });
		expect([call(1), call(1)]).toEqual([false, true]);
		// A peer's letter that starts a turn starts it with the whole line too.
		says("user", "<dev3-ai-message>\nnew work");
		expect([call(2), call(2)]).toEqual([false, true]);
	});
});
