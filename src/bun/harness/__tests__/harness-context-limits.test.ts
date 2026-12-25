import { describe, expect, it } from "vitest";
import { MIN_RESERVE_TOKENS, reserveTokensFor } from "../../../shared/harness-context-limits";
import { isGatedTool } from "../approvals";
import { LIMITS_ENTRY_TYPE, type LineLimits, limitsAtLines, METER_WORDS, type MeterMessage, type MeterPricing, recordMeterLimits, type SoftLimit, withMeters } from "../meter";
import { hardLimitOverrides } from "../turn";

describe("contextLimits (H10b)", () => {
	it("turns the hard fraction into pi's reserveTokens, for every model of the account", () => {
		expect(reserveTokensFor(200_000, 0.85)).toBe(30_000);
		expect(reserveTokensFor(100, 0.15)).toBe(85);
		expect(reserveTokensFor(3, 0.95)).toBe(1);
		// Never less room than pi's own default reserve (review 2690 N3), but at most a quarter of a small window.
		expect(reserveTokensFor(128_000, 0.95)).toBe(MIN_RESERVE_TOKENS);
		expect(reserveTokensFor(1_000_000, 0.95)).toBe(50_000);
		expect(reserveTokensFor(100, 0.95)).toBe(25);
		expect(
			hardLimitOverrides(
				[
					{ provider: "anthropic", id: "big", contextWindow: 1_000_000 },
					{ provider: "openai", id: "unknown-window", contextWindow: 0 },
				],
				() => ({ soft: 0.7, hard: 0.85 }),
			),
		).toEqual({ "anthropic/big": { reserveTokens: 150_000 } });
	});
});

describe("the soft-limit words in the meter (H10b)", () => {
	const PRICING: MeterPricing = { subscriptions: new Set(), subagentTool: null };
	const LIMITS: LineLimits = { soft: 0.6, compactsAt: 0.85, repeat: true, words: 2 };
	const user = (timestamp: number): MeterMessage => ({ role: "user", timestamp });
	const reply = (timestamp: number, totalTokens: number): MeterMessage => ({ role: "assistant", timestamp, stopReason: "toolUse", provider: "fake", usage: { totalTokens } });
	const tool = (timestamp: number): MeterMessage => ({ role: "toolResult", timestamp });
	const lines = (context: MeterMessage[], limits: LineLimits = LIMITS) =>
		withMeters(context, [], 1_000, PRICING, limits)
			.filter((message) => message.role === "custom")
			.map((message) => (message as { content: string }).content);

	it("is a function of the messages before it: each request's earlier lines are the previous request's, byte for byte", () => {
		const context = [user(1), reply(2, 500), tool(3), reply(4, 650), tool(5), reply(6, 700), tool(7)];
		for (let end = 2; end <= context.length; end++) {
			const shorter = lines(context.slice(0, end - 1));
			expect(lines(context.slice(0, end)).slice(0, shorter.length - 1)).toEqual(shorter.slice(0, -1));
		}
	});
});

describe("limits pinned in the session, so a changed setting or default rewrites no line already sent", () => {
	const PRICING: MeterPricing = { subscriptions: new Set(), subagentTool: null };
	const OLD = { soft: 0.6, compactsAt: 0.85 };
	const NEW = { soft: 0.7, compactsAt: 0.85 };
	const user = (timestamp: number): MeterMessage => ({ role: "user", timestamp });
	const reply = (timestamp: number, totalTokens: number): MeterMessage => ({ role: "assistant", timestamp, stopReason: "toolUse", provider: "fake", usage: { totalTokens } });
	const message = (m: MeterMessage) => ({ type: "message", message: m });
	const store = () => {
		const branch: { type: string; message?: MeterMessage; customType?: string; data?: unknown }[] = [];
		return { branch, manager: { getBranch: () => branch, appendCustomEntry: (customType: string, data?: unknown) => (branch.push({ type: "custom", customType, data }), String(branch.length)) } };
	};
	const lines = (context: MeterMessage[], branch: unknown[], fallback: SoftLimit) =>
		withMeters(context, [], 1_000, PRICING, limitsAtLines(branch as never, context, fallback, 1_000))
			.filter((m) => m.role === "custom")
			.map((m) => (m as { content: string }).content);

	it("keeps a line written under words version 1 byte-identical after the upgrade, and uses the current words from the next turn on", () => {
		const tool = (timestamp: number): MeterMessage => ({ role: "toolResult", timestamp });
		const v1 = "over the 70% soft limit, pi compacts at 85%: before a step that could reach 85%, free space with context_edit or compact (keep goal, constraints, progress, next step)";
		const now8 = (left: number) => `over the 700 soft limit, pi compacts at 850: cleanup on until the context reads 350 or less, ${left} to go: before more work, one large batch of context_edit/context_fold on stale bulky output and finished topics`;
		const { branch, manager } = store();
		// A build before words were versioned pinned the same limits, repeat on, with no words version.
		branch.push({ type: "custom", customType: LIMITS_ENTRY_TYPE, data: { ...NEW, repeat: true, before: OLD } });
		const before = [user(1), reply(2, 720), tool(3), reply(4, 730), tool(5)];
		branch.push(...before.map(message));
		const sent = lines(before, branch, OLD);
		expect(sent.slice(1).map((line) => line.slice(line.indexOf("over the")))).toEqual([v1, v1]);
		// The upgraded build appends an entry even though the limits did not change, because its words did.
		expect(recordMeterLimits(manager, NEW, OLD)).toBe(true);
		expect(branch[branch.length - 1].data).toEqual({ ...NEW, repeat: true, words: METER_WORDS });
		expect(recordMeterLimits(manager, NEW, OLD)).toBe(false);
		const after = [...before, user(6), reply(7, 740), tool(8)];
		branch.push(...after.slice(before.length).map(message));
		const now = lines(after, branch, OLD);
		expect(now.slice(0, sent.length - 1)).toEqual(sent.slice(0, -1));
		expect(now.slice(sent.length - 1).map((line) => line.slice(line.indexOf("over the")))).toEqual([now8(380), now8(390)]);
	});
});

describe("the agent has no compact tool", () => {
	it("gives the name no pass through approvals: an extension's own tool under it waits for the user like any other", () => {
		expect(isGatedTool("compact", "<inline:dev3-compact>")).toBe(true);
	});
});

