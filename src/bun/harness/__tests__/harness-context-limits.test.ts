import { describe, expect, it } from "vitest";
import { CHATGPT_ASTRA_WINDOW, contextLimits, DEFAULT_CONTEXT_LIMITS, effectiveHard, contextPoints, isChatgptAstra, limitsForModel, limitsOnWindow, MIN_RESERVE_TOKENS, modelFamily, parseContextLimitsSetting, PRE_RECORD_CONTEXT_LIMITS, reserveTokensFor } from "../../../shared/harness-context-limits";
import { budgetOnModel, type HarnessContextBudget, limitsOfBudget, modelContext } from "../../../shared/harness-context-budget";
import { isGatedTool } from "../approvals";
import { NO_CLEANUP } from "../cleanup";
import { CLEANUP_POLICY, contextExtension } from "../context-edit";
import { cleanupTargetPercent, cleanupWords, formatMeter, fullTokens, LIMITS_ENTRY_TYPE, type LineLimits, limitsAtLines, METER_WORDS, type MeterMessage, type MeterPricing, recordMeterLimits, type SoftLimit, softLimitWords, tokenPoints, withMeters } from "../meter";
import { compactsAt, hardLimitOverrides, meterLimits } from "../turn";

describe("contextLimits (H10b)", () => {
	it("defaults to 80 % soft and 95 % hard", () => {
		expect(contextLimits()).toEqual({ soft: 0.8, hard: 0.95 });
		expect(DEFAULT_CONTEXT_LIMITS).toEqual({ soft: 0.8, hard: 0.95 });
		expect(METER_WORDS).toBe(8);
	});

	it("keeps pi's 16,384-token reserve floor under the 95 % default: each window compacts at the highest point that leaves it", () => {
		const acting = (window: number) => ({ reserve: reserveTokensFor(window, DEFAULT_CONTEXT_LIMITS.hard), at: window - reserveTokensFor(window, DEFAULT_CONTEXT_LIMITS.hard), percent: Math.round(effectiveHard(window, DEFAULT_CONTEXT_LIMITS.hard) * 1000) / 10 });
		// 272k: warn 217.6k, cleanup aim 108.8k, compact at 255,616 (94.0 %), not 258,400 with a 13,600 reserve.
		expect(acting(272_000)).toEqual({ reserve: 16_384, at: 255_616, percent: 94 });
		expect(acting(200_000)).toEqual({ reserve: 16_384, at: 183_616, percent: 91.8 });
		expect(acting(128_000)).toEqual({ reserve: 16_384, at: 111_616, percent: 87.2 });
		expect(acting(64_000)).toEqual({ reserve: 16_000, at: 48_000, percent: 75 });
		// From 327,680 tokens 5 % is at least the floor: the full 95 %.
		expect(acting(327_680)).toEqual({ reserve: 16_384, at: 311_296, percent: 95 });
		expect(acting(400_000)).toEqual({ reserve: 20_000, at: 380_000, percent: 95 });
		expect(acting(1_050_000)).toEqual({ reserve: 52_500, at: 997_500, percent: 95 });
		const on272 = limitsOnWindow(DEFAULT_CONTEXT_LIMITS, 272_000);
		expect([Math.round(on272.soft * 272_000), Math.round((cleanupTargetPercent(on272.soft) / 100) * 272_000)]).toEqual([217_600, 108_800]);
		// The warning stays at 80 % wherever the effective point is at least 5 points above it: windows from about 109k up.
		expect(limitsOnWindow(DEFAULT_CONTEXT_LIMITS, 128_000).soft).toBe(0.8);
		expect(limitsOnWindow(DEFAULT_CONTEXT_LIMITS, 100_000)).toEqual({ soft: 0.79, hard: 1 - 16_384 / 100_000 });
	});

	it("keeps the hard limit above the soft one, raising it when it is not (coordinator ruling)", () => {
		expect(contextLimits({ soft: 0.7, hard: 0.5 })).toEqual({ soft: 0.7, hard: 0.75 });
		expect(contextLimits({ soft: 0.8, hard: 0.8 })).toEqual({ soft: 0.8, hard: 0.85 });
		expect(contextLimits({ soft: 0.9 })).toEqual({ soft: 0.9, hard: 0.95 });
	});

	it("clamps each value into range and replaces what is not a number", () => {
		expect(contextLimits({ soft: 0, hard: 2 })).toEqual({ soft: 0.1, hard: 0.95 });
		expect(contextLimits({ soft: 1 })).toEqual({ soft: 0.9, hard: 0.95 });
		expect(contextLimits({ soft: Number.NaN, hard: "0.9" as never })).toEqual(DEFAULT_CONTEXT_LIMITS);
		expect(contextLimits({ soft: 0.333, hard: 0.777 })).toEqual({ soft: 0.33, hard: 0.78 });
	});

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

	it("leaves the threshold to the account's own pi settings where they set one explicitly", () => {
		const models = [
			{ provider: "anthropic", id: "a", contextWindow: 1_000 },
			{ provider: "anthropic", id: "b", contextWindow: 1_000 },
		];
		expect(hardLimitOverrides(models, () => ({ soft: 0.7, hard: 0.85 }), { reserveTokens: 10 })).toEqual({});
		expect(hardLimitOverrides(models, () => ({ soft: 0.7, hard: 0.85 }), { modelOverrides: { "anthropic/a": { reserveTokens: 10 } } })).toEqual({ "anthropic/b": { reserveTokens: 250 } });
		expect(hardLimitOverrides(models, () => ({ soft: 0.7, hard: 0.85 }), { modelOverrides: { "anthropic/a": {} } })).toEqual({ "anthropic/a": { reserveTokens: 250 }, "anthropic/b": { reserveTokens: 250 } });
	});
});

describe("GPT-6.3 Astra on a ChatGPT sign-in", () => {
	const KEY = "openai/gpt-6.3-astra";
	const on = (contextWindow: number, setting = {}) => limitsForModel(setting, KEY, { contextWindow, chatgptAstra: true });
	const inTokens = (window: number, limits: ReturnType<typeof limitsForModel>) => {
		const acting = limitsOnWindow(limits, window);
		return { cleanup: Math.round(acting.soft * window), target: acting.target && Math.round(acting.target * window), compact: window - reserveTokensFor(window, limits.hard, limits.atHard) + (limits.atHard ? 1 : 0) };
	};

	it("is that one model through ChatGPT credentials only", () => {
		const chatgpt = new Set(["openai", "openai-codex"]);
		expect(isChatgptAstra({ provider: "openai", id: "gpt-6.3-astra" }, chatgpt)).toBe(true);
		expect(isChatgptAstra({ provider: "openai-codex", id: "gpt-6.3-astra" }, chatgpt)).toBe(true);
		expect(isChatgptAstra({ provider: "openai", id: "gpt-6.3-astra" }, new Set())).toBe(false);
		expect(isChatgptAstra({ provider: "openai", id: "gpt-6.2-astra" }, chatgpt)).toBe(false);
		expect(isChatgptAstra({ provider: "vercel", id: "gpt-6.3-astra" }, new Set(["vercel"]))).toBe(false);
	});

	it("cleans up from exactly 350k down to 160k and compacts at 400k of its 600k window", () => {
		expect(CHATGPT_ASTRA_WINDOW).toBe(600_000);
		expect(inTokens(600_000, on(600_000))).toEqual({ cleanup: 350_000, target: 160_000, compact: 400_000 });
		expect(inTokens(500_000, on(500_000))).toEqual({ cleanup: 350_000, target: 160_000, compact: 400_000 });
	});

	it("compacts on reaching 400k; a user's own hard limit keeps pi's comparison", () => {
		const reserve = (setting = {}) => hardLimitOverrides([{ provider: "openai", id: "gpt-6.3-astra", contextWindow: 600_000 }], () => on(600_000, setting))[KEY].reserveTokens;
		// pi compacts when the context is more than the window less the reserve.
		expect(600_000 - reserve()).toBe(399_999);
		expect(600_000 - reserve({ models: { [KEY]: { soft: 0.3 } } })).toBe(399_999);
		expect(600_000 - reserve({ models: { [KEY]: { soft: 0.3, hard: 0.5 } } })).toBe(300_000);
	});

	it("runs on the account's values where 400k does not fit, never on the 220k/300k of the other Astra listings", () => {
		expect(on(272_000)).toEqual(DEFAULT_CONTEXT_LIMITS);
		expect(on(400_000)).toEqual(DEFAULT_CONTEXT_LIMITS);
		expect(modelFamily(KEY, 400_000, true)).toBeNull();
	});

	it("leaves the same id on an API key, and every other model, as they were", () => {
		expect(limitsForModel({}, KEY, { contextWindow: 1_050_000 })).toEqual({ soft: 220_000 / 1_050_000, hard: 300_000 / 1_050_000 });
		expect(limitsForModel({}, "openai/gpt-6.2-sol", { contextWindow: 600_000 })).toEqual(DEFAULT_CONTEXT_LIMITS);
	});

	it("puts the user's own override for the model first, with half its own soft limit as the target", () => {
		expect(on(600_000, { models: { [KEY]: { soft: 0.3, hard: 0.5 } } })).toEqual({ soft: 0.3, hard: 0.5 });
		// The account's general values never replace token defaults, as for the other families.
		expect(inTokens(600_000, on(600_000, { soft: 0.5, hard: 0.6 }))).toEqual({ cleanup: 350_000, target: 160_000, compact: 400_000 });
	});

	it("resolves the points a view shows to the ones a turn records", () => {
		const recorded = (window: number, setting: object) => {
			const { soft, compactsAt } = meterLimits({}, (key, contextWindow) => limitsForModel(setting, key, { contextWindow, chatgptAstra: true }))!(KEY, window);
			return { window, cleanupAt: Math.round(soft * window), compactAt: Math.round(compactsAt! * window) };
		};
		const none = { off: false, reserve: null };
		expect(contextPoints({}, KEY, 600_000, none, true)).toEqual({ window: 600_000, cleanupAt: 350_000, compactAt: 400_000 });
		for (const window of [600_000, 500_000, 272_000]) {
			for (const setting of [{}, { soft: 0.5, hard: 0.6 }, { models: { [KEY]: { soft: 0.3, hard: 0.5 } } }]) expect(contextPoints(setting, KEY, window, none, true)).toEqual(recorded(window, setting));
		}
	});

	it("takes the compaction point of the account's own pi settings, or none when they switch it off", () => {
		expect(contextPoints({}, KEY, 600_000, { off: false, reserve: 100_000 }, true)).toEqual({ window: 600_000, cleanupAt: 350_000, compactAt: 500_000 });
		expect(contextPoints({}, KEY, 600_000, { off: true, reserve: 100_000 }, true)?.compactAt).toBeNull();
	});

	it("tells the model the token points it really runs on", () => {
		const acting = limitsOnWindow(on(600_000), 600_000);
		const words = cleanupWords({ soft: acting.soft, compactsAt: acting.hard, target: acting.target, repeat: true, words: METER_WORDS, cleanup: { ...NO_CLEANUP, phase: "on", reading: 360_000 } } as LineLimits, 600_000);
		expect(words).toContain("over the 350k soft limit, pi compacts at 400k");
		expect(words).toContain("160k or less, 200k to go");
	});
});

describe("Claude's default limits in tokens", () => {
	const KEY = "anthropic/claude-opus-5-6";
	const on = (key: string, window: number, setting = {}) => limitsForModel(setting, key, { contextWindow: window });
	const FOUR = { soft: 0.55, hard: 0.6, target: 0.1, atHard: true };
	const reserve = (window: number, setting = {}) => hardLimitOverrides([{ provider: "anthropic", id: "claude-opus-5-6", contextWindow: window }], (key, size) => on(key, size, setting))[KEY].reserveTokens;

	it("apply to every Claude with a 1M window, whoever serves it", () => {
		for (const key of [KEY, "anthropic/claude-haiku-5-5", "amazon-bedrock/us.anthropic.claude-sonnet-5-5", "openrouter/~anthropic/claude-opus-latest", "github-copilot/claude-fable-5.2"]) expect(on(key, 1_000_000)).toEqual(FOUR);
		// pi compacts past the window less its reserve: on reaching 600,000.
		expect(1_000_000 - reserve(1_000_000)).toBe(599_999);
	});

	it("leave a smaller Claude window and every other model on the percents, always under the window", () => {
		for (const window of [128_000, 200_000, 616_384, 999_999]) {
			expect(on(KEY, window)).toEqual(DEFAULT_CONTEXT_LIMITS);
			expect(window - reserve(window)).toBeLessThan(window);
		}
		for (const key of ["openai/gpt-6.2-sol", "google/gemini-3-pro", "claude/other-model"]) expect(on(key, 1_000_000)).toEqual(DEFAULT_CONTEXT_LIMITS);
		expect(on("openai/gpt-6.3-astra", 1_050_000)).toEqual({ soft: 220_000 / 1_050_000, hard: 300_000 / 1_050_000 });
	});

	it("give way to percents the user saved, for the account or for the model", () => {
		expect(on(KEY, 1_000_000, { soft: 0.7, hard: 0.9 })).toEqual({ soft: 0.7, hard: 0.9 });
		expect(on(KEY, 1_000_000, { soft: 0.8, hard: 0.95 })).toEqual(DEFAULT_CONTEXT_LIMITS);
		expect(on(KEY, 1_000_000, { models: { [KEY]: { soft: 0.3, hard: 0.5 } } })).toEqual({ soft: 0.3, hard: 0.5 });
		expect(on(KEY, 1_000_000, { models: { "anthropic/other": { soft: 0.3, hard: 0.5 } } })).toEqual(FOUR);
		expect(contextPoints({ soft: 0.7, hard: 0.9 }, KEY, 1_000_000, { off: false, reserve: null })).toEqual({ window: 1_000_000, cleanupAt: 700_000, compactAt: 900_000 });
	});

	it("show the points a turn records", () => {
		const recorded = meterLimits({}, (key, window) => on(key!, window!))!(KEY, 1_000_000);
		expect(recorded).toEqual({ soft: 0.55, compactsAt: 0.6, target: 0.1 });
		expect(contextPoints({}, KEY, 1_000_000, { off: false, reserve: null })).toEqual({ window: 1_000_000, cleanupAt: 550_000, compactAt: 600_000 });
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
	const over = (line: string) => line.includes("soft limit");

	it("says it on every line at or above the limit, and stops once the context fell below it", () => {
		const context = [user(1), reply(2, 500), tool(3), reply(4, 650), tool(5), reply(6, 700), tool(7), reply(8, 400), tool(9), reply(10, 900), tool(11)];
		expect(lines(context).map(over)).toEqual([false, false, true, true, false, true]);
		expect(lines(context)[2]).toBe(
			"[dev3 meter] message 1 · call 3 · context 650 of 1.0k tokens (65%) · over the 60% soft limit, pi compacts at 85%: before a step that could reach 85%, free space with context_edit or context_fold, or compact (keep goal, constraints, progress, next step)",
		);
		expect(lines(context)[3]).toBe(
			"[dev3 meter] message 1 · call 4 · context 700 of 1.0k tokens (70%) · over the 60% soft limit, pi compacts at 85%: before a step that could reach 85%, free space with context_edit or context_fold, or compact (keep goal, constraints, progress, next step)",
		);
		// A line an older build pinned names only the crossing, in the words it was sent with.
		const legacy = lines(context, { ...LIMITS, repeat: false });
		expect(legacy.map(over)).toEqual([false, false, true, false, false, true]);
		expect(legacy[2]).toBe(`[dev3 meter] message 1 · call 3 · context 650 of 1.0k tokens (65%) · ${"over the 60% soft limit: free space with context_list and context_edit, or compact (pi compacts at 85%)"}`);
	});

	it("repeats it on every call of a turn above the limit, and on the first call after a new user message", () => {
		// The user's run: 73 % twice, then 80 %, then the next two messages' first calls at 80 %.
		const context = [user(1), reply(2, 730), tool(3), reply(4, 730), tool(5), reply(6, 800), user(7), reply(8, 800), user(9), reply(10, 800), tool(11)];
		const all = lines(context);
		expect(all.map(over)).toEqual([false, true, true, true, true, true]);
		expect(all[4]).toBe(
			"[dev3 meter] message 3 · call 1 · context 800 of 1.0k tokens (80%) · over the 60% soft limit, pi compacts at 85%: before a step that could reach 85%, free space with context_edit or context_fold, or compact (keep goal, constraints, progress, next step)",
		);
	});

	it("stops once a context_edit brings the context back under the limit, and comes back when it grows past again", () => {
		// After the edit the next reply reports the smaller context; the lines that read it carry no words.
		const context = [user(1), reply(2, 750), tool(3), reply(4, 760), tool(5), reply(6, 520), tool(7), reply(8, 540), tool(9), reply(10, 610), tool(11)];
		expect(lines(context).map(over)).toEqual([false, true, true, false, false, true]);
	});

	it("is a function of the messages before it: each request's earlier lines are the previous request's, byte for byte", () => {
		const context = [user(1), reply(2, 500), tool(3), reply(4, 650), tool(5), reply(6, 700), tool(7)];
		for (let end = 2; end <= context.length; end++) {
			const shorter = lines(context.slice(0, end - 1));
			expect(lines(context.slice(0, end)).slice(0, shorter.length - 1)).toEqual(shorter.slice(0, -1));
		}
	});

	it("is not said while a compaction left the size unknown, is said again once a reply reads past the limit, and never without limits", () => {
		const context = [user(1), reply(2, 700), tool(3), reply(4, 700), tool(5), { role: "compactionSummary", timestamp: 6 }, user(7), reply(8, 650), tool(9)];
		expect(lines(context).map(over)).toEqual([false, true, false, true]);
		expect(withMeters(context, [], 1_000, PRICING).some((message) => message.role === "custom" && over((message as { content: string }).content))).toBe(false);
		expect(formatMeter({ message: 1, call: 1, contextTokens: 900, contextWindow: 1_000, costUsd: null })).toBe("[dev3 meter] message 1 · call 1 · context 900 of 1.0k tokens");
	});

	it("names where pi compacts only when dev3's hard limit is what pi uses (review 2690 N2)", () => {
		const context = [user(1), reply(2, 700), tool(3)];
		expect(lines(context, { soft: 0.6, compactsAt: null, repeat: true, words: 2 })[1]).toBe(
			"[dev3 meter] message 1 · call 2 · context 700 of 1.0k tokens (70%) · over the 60% soft limit: before a large step, free space with context_edit or context_fold, or compact (keep goal, constraints, progress, next step)",
		);
		expect(compactsAt("a/m", 0.85)).toBe(0.85);
		expect(compactsAt("a/m", 0.85, { enabled: false })).toBeNull();
		expect(compactsAt("a/m", 0.85, { reserveTokens: 4096 })).toBeNull();
		expect(compactsAt("a/m", 0.85, { modelOverrides: { "a/m": { reserveTokens: 10 } } })).toBeNull();
		expect(compactsAt("a/other", 0.85, { modelOverrides: { "a/m": { reserveTokens: 10 } } })).toBe(0.85);
	});

	it("gives a subagent no soft limit: it has no context tools (review 2690 N5)", () => {
		expect(meterLimits({ subagent: { parentRunId: "p", depth: 1 } } as never, () => ({ soft: 0.6, hard: 0.85 }))).toBeNull();
		expect(meterLimits({}, () => ({ soft: 0.6, hard: 0.85 }))?.("a/m", null)).toEqual({ soft: 0.6, compactsAt: 0.85 });
		// H10c: each model's own limits, by its key.
		const perModel = meterLimits({}, (key) => limitsForModel({ models: { "a/small": { soft: 0.3, hard: 0.5 } } }, key));
		expect(perModel?.("a/small", null)).toEqual({ soft: 0.3, compactsAt: 0.5 });
		expect(perModel?.("a/other", null)).toEqual({ soft: 0.8, compactsAt: 0.95 });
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

	it("records the limits only when they change, the first time with what the lines before it used", () => {
		const { branch, manager } = store();
		expect(recordMeterLimits(manager, NEW, OLD)).toBe(true);
		expect(branch).toEqual([{ type: "custom", customType: LIMITS_ENTRY_TYPE, data: { ...NEW, repeat: true, words: METER_WORDS, before: OLD } }]);
		expect(recordMeterLimits(manager, NEW, OLD)).toBe(false);
		expect(recordMeterLimits(manager, OLD, OLD)).toBe(true);
		expect(branch[1].data).toEqual({ ...OLD, repeat: true, words: METER_WORDS });
		// A switch from a 200k model at 85 % to a 64k one that compacts at 75 %: same soft limit, new words (review 2697 N1).
		expect(recordMeterLimits(manager, { soft: 0.6, compactsAt: 0.75 }, OLD)).toBe(true);
		expect(branch[2].data).toEqual({ soft: 0.6, compactsAt: 0.75, repeat: true, words: METER_WORDS });
	});

	it("pins the window lines name once a ceiling of the user's own moves it, for the lines before it too", () => {
		const { branch, manager } = store();
		const window = (now: number) => ({ now, standard: 1_000 });
		expect(recordMeterLimits(manager, NEW, OLD, window(1_000))).toBe(true);
		expect(branch[0].data).not.toHaveProperty("shown");
		const before = [user(1), reply(2, 100)];
		branch.push(...before.map(message));
		const all = [...before, user(3), reply(4, 200), user(5), reply(6, 300), user(7)];
		const read = (count: number, current: number) =>
			withMeters(all.slice(0, count), [], current, PRICING, limitsAtLines(branch as never, all.slice(0, count), OLD, current)).flatMap((m) => (m.role === "custom" ? [/of (\S+) tokens/.exec((m as { content: string }).content)?.[1]] : []));
		expect(recordMeterLimits(manager, NEW, OLD, window(500))).toBe(true);
		expect(recordMeterLimits(manager, NEW, OLD, window(500))).toBe(false);
		branch.push(...all.slice(2, 4).map(message));
		expect(read(4, 500)).toEqual(["1.0k", "500", "500"]);
		expect(recordMeterLimits(manager, NEW, OLD, window(1_000))).toBe(true);
		branch.push(...all.slice(4).map(message));
		expect(read(7, 1_000)).toEqual(["1.0k", "500", "1.0k", "1.0k"]);
	});

	it("records the same limits again, with repeat, after an entry an older build wrote without it", () => {
		const { branch, manager } = store();
		branch.push({ type: "custom", customType: LIMITS_ENTRY_TYPE, data: { ...NEW, before: OLD } });
		expect(recordMeterLimits(manager, NEW, OLD)).toBe(true);
		expect(branch[1].data).toEqual({ ...NEW, repeat: true, words: METER_WORDS });
		expect(recordMeterLimits(manager, NEW, OLD)).toBe(false);
	});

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

	/** One turn per limit: each records its limits before its prompt, and every earlier line stays as it was sent. */
	const turns = (fills: number[][], limits: SoftLimit[]) => {
		const tool = (timestamp: number): MeterMessage => ({ role: "toolResult", timestamp });
		const { branch, manager } = store();
		const context: MeterMessage[] = [];
		let sent: string[] = [];
		let clock = 0;
		const perTurn = limits.map((limit, index) => {
			recordMeterLimits(manager, limit, limits[0]);
			const added: MeterMessage[] = [user(++clock)];
			for (const fill of fills[index]) added.push(reply(++clock, fill), tool(++clock));
			context.push(...added);
			branch.push(...added.map(message));
			// The last request's fresh line ends at its tool result; this turn's first line moves past the new user message.
			const now = lines(context, branch, limits[0]);
			const kept = Math.max(0, sent.length - 1);
			expect(now.slice(0, kept)).toEqual(sent.slice(0, kept));
			const fresh = now.slice(kept);
			sent = now;
			return fresh;
		});
		return perTurn.map((fresh) => fresh.filter((line) => line.includes("soft limit")).map((line) => line.slice(line.indexOf("over the"))));
	};

	it("announces a soft limit lowered below the context's fill from the next line on (review 2697 W1)", () => {
		// 65 % under 70 %: no words. Warn lowered to 50 %: every line of the next turn, from its first call, says so.
		const words = (left: number) => `over the 500 soft limit, pi compacts at 850: cleanup on until the context reads 250 or less, ${left} to go: before more work, one large batch of context_edit/context_fold on stale bulky output and finished topics`;
		expect(turns([[600, 650], [680, 690]], [NEW, { soft: 0.5, compactsAt: 0.85 }])).toEqual([[], [words(400), words(430), words(440)]]);
	});

	it("announces a new compaction point under the same soft limit, as on a switch from 200k at 85 % to 64k at 75 % (review 2697 N1)", () => {
		const said = turns([[720, 730], [740, 745]], [{ soft: 0.7, compactsAt: 0.85 }, { soft: 0.7, compactsAt: 0.75 }]);
		expect(said.map((words) => words.length)).toEqual([2, 3]);
		expect(said[0].every((words) => words.includes("pi compacts at 850"))).toBe(true);
		expect(said[1].every((words) => words.includes("pi compacts at 750"))).toBe(true);
	});

	it("stops the words once a raised soft limit is above the fill", () => {
		expect(turns([[720, 730], [740, 745]], [NEW, { soft: 0.8, compactsAt: 0.85 }]).map((words) => words.length)).toEqual([2, 0]);
	});

	it("announces GPT Astra's default as the conversation switches to it, and stays quiet as it switches back under 70 %", () => {
		const acting = (key: string): SoftLimit => {
			const { soft, hard } = limitsOnWindow(limitsForModel(undefined, key, { contextWindow: 1_050_000 }), 1_050_000);
			return { soft, compactsAt: hard };
		};
		const [astra, plain] = [acting("openai/gpt-astra"), acting("openai/gpt-5")];
		const said = turns([[240, 250], [260, 270], [280, 300], [310, 320]], [plain, astra, plain, astra]);
		expect(said.map((words) => words.length)).toEqual([0, 3, 0, 3]);
		expect(said[1][0]).toMatch(/^over the 210 soft limit.*pi compacts at 286/);
	});

	it("keeps every line as sent while one GPT Astra model moves between a 272k and a 1.05M window (review 2697 N2)", () => {
		const acting = (window: number): SoftLimit => {
			const { soft, hard } = limitsOnWindow(limitsForModel(undefined, "openai/gpt-astra", { contextWindow: window }), window);
			return { soft, compactsAt: hard };
		};
		const [small, wide] = [acting(272_000), acting(1_050_000)];
		expect(small).toEqual({ soft: 0.8, compactsAt: 1 - 16_384 / 272_000 });
		const said = turns([[240, 250], [260, 270], [280, 300], [310, 320], [820, 830]], [small, wide, small, wide, small]);
		expect(said.map((words) => words.length)).toEqual([0, 3, 0, 3, 2]);
		expect(said[1][0]).toMatch(/^over the 210 soft limit.*pi compacts at 286/);
		expect(said[4][0]).toMatch(/^over the 800 soft limit.*pi compacts at 940/);
	});

	it("keeps every line written before the new default byte-identical, and uses it from the next turn on", () => {
		const tool = (timestamp: number): MeterMessage => ({ role: "toolResult", timestamp });
		// The last request before the upgrade: its fresh line saw 65 %, past the old 60 % soft limit.
		const first = [user(1), reply(2, 650), tool(3)];
		const before = lines(first, [], OLD);
		expect(before[1]).toContain("over the 60% soft limit");
		// The default is now 70 %: the next turn records it before its prompt.
		const { branch, manager } = store();
		branch.push(...[...first, reply(4, 700)].map(message));
		recordMeterLimits(manager, NEW, OLD);
		const second = [...first, reply(4, 700), user(5), reply(6, 760), tool(7)];
		branch.push(...second.slice(4).map(message));
		const after = lines(second, branch, NEW);
		expect(after.slice(0, before.length)).toEqual(before);
		// The next turn's lines read under 70 % and repeat the words: METER_WORDS0 %, then 76 %.
		expect(after[2]).toContain("over the 700 soft limit");
		expect(after[3]).toContain("over the 700 soft limit");
		// Without the record the same history is re-read under 70 % and the line already sent is rewritten.
		expect(lines(second, branch.filter((entry) => entry.type === "message"), NEW)[1]).not.toEqual(before[1]);
	});
});

describe("lines an older build wrote, which named the soft limit only where the context crossed it", () => {
	const PRICING: MeterPricing = { subscriptions: new Set(), subagentTool: null };
	const LIMITS = { soft: 0.7, compactsAt: 0.85 };
	const user = (timestamp: number): MeterMessage => ({ role: "user", timestamp });
	const reply = (timestamp: number, totalTokens: number): MeterMessage => ({ role: "assistant", timestamp, stopReason: "toolUse", provider: "fake", usage: { totalTokens } });
	const tool = (timestamp: number): MeterMessage => ({ role: "toolResult", timestamp });
	const message = (m: MeterMessage) => ({ type: "message", message: m });
	const lines = (context: MeterMessage[], branch: unknown[]) =>
		withMeters(context, [], 1_000, PRICING, limitsAtLines(branch as never, context, LIMITS, 1_000))
			.filter((m) => m.role === "custom")
			.map((m) => (m as { content: string }).content);
	const over = (line: string) => line.includes("soft limit");

	it("keeps them byte-identical, and repeats the words from the first turn after the upgrade on", () => {
		// The older build recorded the limits without repeat, and its lines named the 73 % crossing once.
		const branch: { type: string; message?: MeterMessage; customType?: string; data?: unknown }[] = [{ type: "custom", customType: LIMITS_ENTRY_TYPE, data: { ...LIMITS, before: LIMITS } }];
		const first = [user(1), reply(2, 730), tool(3), reply(4, 730), tool(5), reply(6, 800), tool(7)];
		branch.push(...first.map(message));
		const sent = lines(first, branch);
		expect(sent.map(over)).toEqual([false, true, false, false]);
		// That request's reply ends the turn; the upgraded build records the same limits with repeat before its first prompt.
		branch.push(message(reply(8, 800)));
		const manager = { getBranch: () => branch, appendCustomEntry: (customType: string, data?: unknown) => (branch.push({ type: "custom", customType, data }), String(branch.length)) };
		recordMeterLimits(manager, LIMITS, LIMITS);
		const second = [...first, reply(8, 800), user(9), reply(10, 800), tool(11)];
		branch.push(...second.slice(first.length + 1).map(message));
		const now = lines(second, branch);
		expect(now.slice(0, sent.length)).toEqual(sent);
		expect(now.slice(sent.length).map(over)).toEqual([true, true]);
	});
});

describe("lines from before a session's first limits entry (review 2706 W1)", () => {
	const PRICING: MeterPricing = { subscriptions: new Set(), subagentTool: null };
	const OLD = { soft: 0.6, compactsAt: 0.85 };
	const NEW = { soft: 0.7, compactsAt: 0.85 };
	const user = (timestamp: number): MeterMessage => ({ role: "user", timestamp });
	const reply = (timestamp: number, totalTokens: number): MeterMessage => ({ role: "assistant", timestamp, stopReason: "toolUse", provider: "fake", usage: { totalTokens } });
	const tool = (timestamp: number): MeterMessage => ({ role: "toolResult", timestamp });
	const message = (m: MeterMessage) => ({ type: "message", message: m });
	const OLD_WORDS = "over the 60% soft limit: free space with context_list and context_edit, or compact (pi compacts at 85%)";

	it("keep the crossing-only rule and the old words, byte for byte, once the first entry is recorded after them", () => {
		// A session from before limits were recorded: it crossed 60 % at 65 % and stayed past it at 70 %.
		const first = [user(1), reply(2, 500), tool(3), reply(4, 650), tool(5), reply(6, 700), tool(7)];
		const branch: { type: string; message?: MeterMessage; customType?: string; data?: unknown }[] = [...first, reply(8, 720)].map(message);
		const manager = { getBranch: () => branch, appendCustomEntry: (customType: string, data?: unknown) => (branch.push({ type: "custom", customType, data }), String(branch.length)) };
		recordMeterLimits(manager, NEW, OLD);
		const second = [...first, reply(8, 720), user(9), reply(10, 730), tool(11)];
		branch.push(...second.slice(first.length + 1).map(message));
		const all = withMeters(second, [], 1_000, PRICING, limitsAtLines(branch as never, second, NEW, 1_000))
			.filter((m) => m.role === "custom")
			.map((m) => (m as { content: string }).content);
		expect(all.slice(0, 5)).toEqual([
			"[dev3 meter] message 1 · call 1 · context unknown of 1.0k tokens",
			"[dev3 meter] message 1 · call 2 · context 500 of 1.0k tokens (50%)",
			`[dev3 meter] message 1 · call 3 · context 650 of 1.0k tokens (65%) · ${OLD_WORDS}`,
			"[dev3 meter] message 1 · call 4 · context 700 of 1.0k tokens (70%)",
			"[dev3 meter] message 2 · call 1 · context 720 of 1.0k tokens · over the 700 soft limit, pi compacts at 850: cleanup on until the context reads 350 or less, 370 to go: before more work, one large batch of context_edit/context_fold on stale bulky output and finished topics",
		]);
	});
});

describe("the agent has no compact tool", () => {
	it("gives the name no pass through approvals: an extension's own tool under it waits for the user like any other", () => {
		expect(isGatedTool("compact", "<inline:dev3-compact>")).toBe(true);
	});

	it("registers the four context tools and nothing that compacts", () => {
		const tools: { name: string; description: string; promptSnippet?: string; promptGuidelines?: string[] }[] = [];
		contextExtension()({ on: () => {}, registerTool: (tool: never) => tools.push(tool) } as never);
		expect(tools.map((tool) => tool.name)).toEqual(["context_list", "context_edit", "context_fold", "context_read"]);
		expect(tools[0].description).toContain(CLEANUP_POLICY);
		// The one mention is the user's own command.
		const said = tools.map((tool) => [tool.description, tool.promptSnippet, ...(tool.promptGuidelines ?? [])].join(" ")).join(" ");
		expect(said.match(/\S*compact\S*/gi)).toEqual(["/compact."]);
	});

	it("names no compact call in a new meter line, whatever the cleanup's state, and still says where pi compacts", () => {
		const on = { ...NO_CLEANUP, phase: "on" as const, reading: 900 };
		const states = [on, { ...on, edited: 100 }, { ...on, edited: 900 }, { ...NO_CLEANUP, reading: 300, news: "done" as const }, { ...on, phase: "paused" as const, news: "paused" as const, reason: "small" as const, resumeAt: 990 }];
		for (const cleanup of states) {
			const words = cleanupWords({ soft: 0.8, compactsAt: 0.95, repeat: true, words: METER_WORDS, cleanup }, 1_000) ?? "";
			expect(words.replaceAll("pi compacts", "")).not.toContain("compact");
		}
		expect(cleanupWords({ soft: 0.8, compactsAt: 0.95, repeat: true, words: METER_WORDS, cleanup: on }, 1_000)).toContain("pi compacts at 950");
	});
});

describe("an account's limits per model (H10c)", () => {
	it("takes the model's own values first, then the account's, then the defaults, clamped", () => {
		const setting = { soft: 0.5, models: { "anthropic/m": { hard: 0.7 }, "openai/x": { soft: 0.92 } } };
		expect(limitsForModel(setting, "anthropic/m")).toEqual({ soft: 0.5, hard: 0.7 });
		expect(limitsForModel(setting, "anthropic/other")).toEqual({ soft: 0.5, hard: 0.95 });
		expect(limitsForModel(setting, "openai/x")).toEqual({ soft: 0.9, hard: 0.95 });
		expect(limitsForModel(setting, null)).toEqual({ soft: 0.5, hard: 0.95 });
		expect(limitsForModel(null, "anthropic/m")).toEqual(DEFAULT_CONTEXT_LIMITS);
	});

	it("parses only well-formed numbers and provider/model keys", () => {
		expect(parseContextLimitsSetting(null)).toEqual({});
		expect(parseContextLimitsSetting([1])).toEqual({});
		expect(parseContextLimitsSetting({ soft: Number.NaN, hard: 0.8, models: { "a/b": { soft: 0.3, hard: "9" }, bad: { soft: 0.3 }, "a/c": null } })).toEqual({
			hard: 0.8,
			models: { "a/b": { soft: 0.3 }, "a/c": {} },
		});
	});
});

describe("GPT Astra's built-in limits in tokens", () => {
	const tokens = (fraction: number, window: number) => Math.round(fraction * window);

	it("belongs to every model id containing astra, from any provider, and never by the provider's name", () => {
		expect(modelFamily("openai/gpt-astra", 1_050_000)?.family).toBe("GPT Astra");
		expect(modelFamily("openrouter/openai/GPT-Astra-mini", 1_050_000)?.family).toBe("GPT Astra");
		expect(modelFamily("astra/gpt-5", 1_050_000)).toBeNull();
		expect(modelFamily("gpt-astra", 1_050_000)).toBeNull();
		expect(modelFamily(null, 1_050_000)).toBeNull();
	});

	it("applies only on a window where pi can compact at 300k: 300k plus its 16,384 reserve floor (review 2697 N2, round-3 N2)", () => {
		expect(modelFamily("openai/gpt-astra", 316_384)?.family).toBe("GPT Astra");
		expect(tokens(limitsOnWindow(limitsForModel(undefined, "openai/gpt-astra", { contextWindow: 316_384 }), 316_384).hard, 316_384)).toBe(300_000);
		expect(modelFamily("openai/gpt-astra", 316_383)).toBeNull();
		expect(modelFamily("openai/gpt-astra", 300_001)).toBeNull();
		expect(modelFamily("openai/gpt-astra", 272_000)).toBeNull();
		expect(modelFamily("openai/gpt-astra", 0)).toBeNull();
		expect(modelFamily("openai/gpt-astra", null)).toBeNull();
	});

	it("warns at 220k and compacts at 300k on a 1.05M window", () => {
		const limits = limitsForModel(undefined, "openrouter/openai/gpt-astra", { contextWindow: 1_050_000 });
		expect(tokens(limits.soft, 1_050_000)).toBe(220_000);
		expect(tokens(limits.hard, 1_050_000)).toBe(300_000);
		expect(tokens(limitsOnWindow(limits, 1_050_000).hard, 1_050_000)).toBe(300_000);
		// pi's reserve for it: the rest of the window, so it compacts at 300k too.
		expect(hardLimitOverrides([{ provider: "openrouter", id: "openai/gpt-astra", contextWindow: 1_050_000 }], (key, window) => limitsForModel(undefined, key, { contextWindow: window }))).toEqual({
			"openrouter/openai/gpt-astra": { reserveTokens: 750_000 },
		});
	});

	it("on 272k runs on the account's values, else 80/95: 217.6k, and pi compacts at 255.6k after its reserve floor (review 2697 N2)", () => {
		const limits = limitsForModel(undefined, "openai/gpt-astra", { contextWindow: 272_000 });
		expect(limits).toEqual(DEFAULT_CONTEXT_LIMITS);
		expect([tokens(limits.soft, 272_000), tokens(limits.hard, 272_000), tokens(limitsOnWindow(limits, 272_000).hard, 272_000)]).toEqual([217_600, 258_400, 255_616]);
		expect(limitsForModel({ soft: 0.5, hard: 0.6 }, "openai/gpt-astra", { contextWindow: 272_000 })).toEqual({ soft: 0.5, hard: 0.6 });
		expect(hardLimitOverrides([{ provider: "openai", id: "gpt-astra", contextWindow: 272_000 }], (key, window) => limitsForModel(undefined, key, { contextWindow: window }))).toEqual({
			"openai/gpt-astra": { reserveTokens: 16_384 },
		});
	});

	it("loses to the user's model override, field by field, and beats the account's values", () => {
		const window = { contextWindow: 1_050_000 };
		const account = { soft: 0.5, hard: 0.6 };
		expect(tokens(limitsForModel(account, "openai/gpt-astra", window).soft, 1_050_000)).toBe(220_000);
		expect(limitsForModel({ ...account, models: { "openai/gpt-astra": { soft: 0.3, hard: 0.4 } } }, "openai/gpt-astra", window)).toEqual({ soft: 0.3, hard: 0.4 });
		const softOnly = limitsForModel({ ...account, models: { "openai/gpt-astra": { soft: 0.15 } } }, "openai/gpt-astra", window);
		expect(softOnly.soft).toBe(0.15);
		expect(tokens(softOnly.hard, 1_050_000)).toBe(300_000);
		// Another model still runs on the account's values.
		expect(limitsForModel(account, "openai/gpt-5", window)).toEqual(account);
	});

	it("resolves a saved override exactly, so an edited row still compacts at 300k, and rounds only the account's values (review 2697 round-3 W1)", () => {
		const saved = { soft: 0.5, hard: 0.95, models: { "vercel/openai/gpt-astra": { soft: 0.22, hard: 300_000 / 1_050_000 } } };
		const limits = limitsForModel(saved, "vercel/openai/gpt-astra", { contextWindow: 1_050_000 });
		expect(limits.hard * 1_050_000).toBe(300_000);
		expect(hardLimitOverrides([{ provider: "vercel", id: "openai/gpt-astra", contextWindow: 1_050_000 }], (key, window) => limitsForModel(saved, key, { contextWindow: window }))).toEqual({
			"vercel/openai/gpt-astra": { reserveTokens: 750_000 },
		});
		expect(limitsForModel({ soft: 0.333, hard: 0.6 }, "a/m")).toEqual({ soft: 0.33, hard: 0.6 });
		expect(limitsForModel({ soft: 0.333, hard: 0.6, models: { "a/m": { soft: 0.2 } } }, "a/m")).toEqual({ soft: 0.2, hard: 0.6 });
	});

	it("applies only where the window is known, and never to the limits a session ran on before it recorded any", () => {
		expect(limitsForModel({ soft: 0.5, hard: 0.6 }, "openai/gpt-astra")).toEqual({ soft: 0.5, hard: 0.6 });
		expect(limitsForModel(undefined, "openai/gpt-astra", { contextWindow: 1_050_000, defaults: PRE_RECORD_CONTEXT_LIMITS, families: false })).toEqual(PRE_RECORD_CONTEXT_LIMITS);
	});
});

describe("where pi really compacts once the reserve floor applies (review 2690 N-b)", () => {
	it("reports the effective point, and keeps the soft limit 5 points below it", () => {
		expect(effectiveHard(64_000, 0.85)).toBe(0.75);
		expect(effectiveHard(128_000, 0.95)).toBeCloseTo(0.872, 3);
		expect(effectiveHard(1_000_000, 0.95)).toBe(0.95);
		// A window that is no round number: pi's reserve is 95 % rounded to whole tokens, which is not compacting earlier.
		expect(effectiveHard(1_047_576, 0.95)).toBe(0.95);
		expect(effectiveHard(1_047_576, 0.85)).toBe(0.85);
		expect(limitsOnWindow({ soft: 0.8, hard: 0.95 }, 1_047_576)).toEqual({ soft: 0.8, hard: 0.95 });
		expect(effectiveHard(0, 0.85)).toBe(0.85);
		expect(limitsOnWindow({ soft: 0.8, hard: 0.85 }, 64_000)).toEqual({ soft: 0.7, hard: 0.75 });
		expect(limitsOnWindow({ soft: 0.6, hard: 0.85 }, 200_000)).toEqual({ soft: 0.6, hard: 0.85 });
	});

	it("names the effective point in the soft words, and leaves the account's own pi threshold alone", () => {
		const limits = meterLimits({}, () => ({ soft: 0.8, hard: 0.85 }));
		expect(limits?.("a/m", 64_000)).toEqual({ soft: 0.7, compactsAt: 0.75 });
		expect(softLimitWords({ soft: 0.7, compactsAt: 0.75, repeat: true, words: 2 })).toContain("over the 70% soft limit");
		expect(softLimitWords({ soft: 0.7, compactsAt: 0.872, repeat: true, words: 2 })).toContain("pi compacts at 87%: before a step that could reach 87%");
		expect(meterLimits({}, () => ({ soft: 0.8, hard: 0.85 }), { reserveTokens: 100 })?.("a/m", 64_000)).toEqual({ soft: 0.8, compactsAt: null });
	});
});

describe("lines sent with words 4, one pass toward half the soft limit, which an open conversation keeps", () => {
	const PRICING: MeterPricing = { subscriptions: new Set(), subagentTool: null };
	const WINDOW = 272_000;
	const user = (timestamp: number): MeterMessage => ({ role: "user", timestamp });
	const reply = (timestamp: number, totalTokens: number): MeterMessage => ({ role: "assistant", timestamp, stopReason: "toolUse", provider: "fake", usage: { totalTokens } });
	const tool = (timestamp: number): MeterMessage => ({ role: "toolResult", timestamp });
	const message = (m: MeterMessage) => ({ type: "message", message: m });
	const lines = (context: MeterMessage[], limits: LineLimits | ((end: number) => LineLimits), window = WINDOW) =>
		withMeters(context, [], window, PRICING, limits)
			.filter((m) => m.role === "custom")
			.map((m) => (m as { content: string }).content);
	const wordsOf = (line: string) => (line.includes("over the") ? line.slice(line.indexOf("over the")) : null);
	const DEFAULT_WORDS = "over the 80% soft limit, pi compacts at 94%: before more work, one batched context_edit/context_fold of stale bulky output and finished topics toward 40% (109k); compact only as last resort";
	/** What the turn hands the meter for one model on one window: the account's limits as they act there. */
	const acting = (setting: Parameters<typeof limitsForModel>[0], key: string, window: number): LineLimits => {
		const limit = meterLimits({}, (modelKey, contextWindow) => limitsForModel(setting, modelKey, { contextWindow }))!(key, window);
		return { ...limit, repeat: true, words: 4 };
	};

	it("says the same words on every consecutive call at or above the default soft limit, aiming at 40 % used (108.8k of 272k)", () => {
		const limits = acting(undefined, "openai/gpt-5", WINDOW);
		expect(limits).toEqual({ soft: 0.8, compactsAt: 1 - 16_384 / WINDOW, repeat: true, words: 4 });
		const context = [user(1), reply(2, 217_600), tool(3), reply(4, 225_000), tool(5), reply(6, 240_000), tool(7), user(8), reply(9, 250_000), tool(10)];
		const all = lines(context, limits);
		expect(all[1]).toBe(`[dev3 meter] message 1 · call 2 · context 218k of 272k tokens (80%) · ${DEFAULT_WORDS}`);
		// One token under 80 % says nothing.
		expect(wordsOf(lines([user(1), reply(2, 217_599), tool(3)], limits)[1])).toBeNull();
		expect(all.slice(1).map(wordsOf)).toEqual(all.slice(1).map(() => DEFAULT_WORDS));
		// Append-only: every request's earlier lines are the previous request's, byte for byte.
		for (let end = 2; end <= context.length; end++) {
			const shorter = lines(context.slice(0, end - 1), limits);
			expect(lines(context.slice(0, end), limits).slice(0, shorter.length - 1)).toEqual(shorter.slice(0, -1));
		}
	});

	it("is quiet below the soft limit and after a cleanup brought the fill under it, and says it again once work refills past it", () => {
		const limits = acting(undefined, "openai/gpt-5", WINDOW);
		const context = [user(1), reply(2, 150_000), tool(3), reply(4, 225_000), tool(5), reply(6, 100_000), tool(7), reply(8, 120_000), tool(9), reply(10, 220_000), tool(11)];
		expect(lines(context, limits).map((line) => wordsOf(line) !== null)).toEqual([false, false, true, false, false, true]);
	});

	it("derives the target from custom limits, token-based ones included, and never names the default's 80/40 for them", () => {
		const half = acting({ soft: 0.5, hard: 0.8 }, "openai/gpt-5", WINDOW);
		expect(wordsOf(lines([user(1), reply(2, 140_000), tool(3)], half)[1])).toBe(
			"over the 50% soft limit, pi compacts at 80%: before more work, one batched context_edit/context_fold of stale bulky output and finished topics toward 25% (68.0k); compact only as last resort",
		);
		// A per-model override converted from tokens (Settings keeps it exact): 100k soft of 272k.
		const tokens = acting({ models: { "openai/gpt-5": { soft: 100_000 / WINDOW, hard: 0.6 } } }, "openai/gpt-5", WINDOW);
		const tokenWords = wordsOf(lines([user(1), reply(2, 110_000), tool(3)], tokens)[1]);
		expect(tokenWords).toContain("over the 37% soft limit, pi compacts at 60%");
		expect(tokenWords).toContain("toward 19% (51.7k)");
		// GPT Astra's built-in 220k/300k token limits on its 1.05M window.
		const astra = acting(undefined, "openai/gpt-astra", 1_050_000);
		const astraWords = wordsOf(lines([user(1), reply(2, 240_000), tool(3)], astra, 1_050_000)[1]);
		expect(astraWords).toMatch(/^over the 21% soft limit, pi compacts at 29%: .* toward 11% \(116k\); compact only as last resort$/);
		for (const words of [tokenWords, astraWords]) expect(words).not.toMatch(/\b(40|80)%/);
	});

	it("leaves pi's compaction point out when the account's own pi settings decide it", () => {
		const own = meterLimits({}, () => ({ soft: 0.6, hard: 0.85 }), { enabled: false })!("a/m", 1_000);
		expect(own.compactsAt).toBeNull();
		expect(softLimitWords({ ...own, repeat: true, words: 4 }, 1_000)).toBe(
			"over the 60% soft limit: before more work, one batched context_edit/context_fold of stale bulky output and finished topics toward 30% (300); compact only as last resort",
		);
	});

	it("keeps the target meaningfully below every soft limit Settings allows", () => {
		for (let soft = 10; soft <= 90; soft++) {
			const target = cleanupTargetPercent(soft / 100);
			expect(target).toBeGreaterThanOrEqual(1);
			expect(target).toBeLessThanOrEqual(Math.min(Math.ceil(soft / 2), soft - 5));
		}
		expect(cleanupTargetPercent(0.8)).toBe(40);
		expect(cleanupTargetPercent(0.7)).toBe(35);
		// Words 3 lines, already sent, keep their 3/7.
		expect(cleanupTargetPercent(0.7, 3)).toBe(30);
	});

	it("keeps words-2 lines byte-identical after the upgrade, and uses the cleanup words from the next turn on", () => {
		const LIMITS = { soft: 0.7, compactsAt: 0.85 };
		const v2 = "over the 70% soft limit, pi compacts at 85%: before a step that could reach 85%, free space with context_edit or context_fold, or compact (keep goal, constraints, progress, next step)";
		const branch: { type: string; message?: MeterMessage; customType?: string; data?: unknown }[] = [{ type: "custom", customType: LIMITS_ENTRY_TYPE, data: { ...LIMITS, repeat: true, words: 2, before: LIMITS } }];
		const manager = { getBranch: () => branch, appendCustomEntry: (customType: string, data?: unknown) => (branch.push({ type: "custom", customType, data }), String(branch.length)) };
		const first = [user(1), reply(2, 195_000), tool(3), reply(4, 200_000), tool(5)];
		branch.push(...first.map(message));
		const sent = lines(first, limitsAtLines(branch as never, first, LIMITS, WINDOW));
		expect(sent.slice(1).map(wordsOf)).toEqual([v2, v2]);
		expect(recordMeterLimits(manager, LIMITS, LIMITS)).toBe(true);
		expect(branch[branch.length - 1].data).toEqual({ ...LIMITS, repeat: true, words: METER_WORDS });
		expect(recordMeterLimits(manager, LIMITS, LIMITS)).toBe(false);
		const second = [...first, user(6), reply(7, 205_000), tool(8)];
		branch.push(...second.slice(first.length).map(message));
		const now = lines(second, limitsAtLines(branch as never, second, LIMITS, WINDOW));
		expect(now.slice(0, sent.length - 1)).toEqual(sent.slice(0, -1));
		const now8 = (left: string) => `over the 190k soft limit, pi compacts at 231k: cleanup on until the context reads 95.2k or less, ${left} to go: before more work, one large batch of context_edit/context_fold on stale bulky output and finished topics`;
		expect(now.slice(sent.length - 1).map(wordsOf)).toEqual([now8("105k"), now8("110k")]);
	});

	it("keeps words-3 lines, aiming at 3/7, byte-identical after the upgrade, and cleans up to half from the next turn on", () => {
		const OLD = { soft: 0.7, compactsAt: 0.85 };
		const NEW = { soft: 0.8, compactsAt: 1 - 16_384 / WINDOW };
		const v3 = "over the 70% soft limit, pi compacts at 85%: before more work, one batched context_edit/context_fold of stale bulky output and finished topics toward 30% (81.6k); compact only as last resort";
		const branch: { type: string; message?: MeterMessage; customType?: string; data?: unknown }[] = [{ type: "custom", customType: LIMITS_ENTRY_TYPE, data: { ...OLD, repeat: true, words: 3, before: OLD } }];
		const manager = { getBranch: () => branch, appendCustomEntry: (customType: string, data?: unknown) => (branch.push({ type: "custom", customType, data }), String(branch.length)) };
		const first = [user(1), reply(2, 220_000), tool(3), reply(4, 225_000), tool(5)];
		branch.push(...first.map(message));
		const sent = lines(first, limitsAtLines(branch as never, first, OLD, WINDOW));
		expect(sent.slice(1).map(wordsOf)).toEqual([v3, v3]);
		// The new default and the new words both start at the next turn.
		expect(recordMeterLimits(manager, NEW, OLD)).toBe(true);
		expect(branch[branch.length - 1].data).toEqual({ ...NEW, repeat: true, words: METER_WORDS });
		const second = [...first, user(6), reply(7, 230_000), tool(8)];
		branch.push(...second.slice(first.length).map(message));
		const now = lines(second, limitsAtLines(branch as never, second, OLD, WINDOW));
		expect(now.slice(0, sent.length - 1)).toEqual(sent.slice(0, -1));
		const now8 = (left: string) => `over the 218k soft limit, pi compacts at 256k: cleanup on until the context reads 109k or less, ${left} to go: before more work, one large batch of context_edit/context_fold on stale bulky output and finished topics`;
		expect(now.slice(sent.length - 1).map(wordsOf)).toEqual([now8("116k"), now8("121k")]);
	});

	it("costs about what the words it replaces did on every repeated line, and keeps the standing policy in context_list", () => {
		const v2 = softLimitWords({ soft: 0.9, compactsAt: 0.95, repeat: true, words: 2 });
		const v4 = softLimitWords({ soft: 0.9, compactsAt: 0.95, repeat: true, words: 4 }, 1_050_000);
		expect(v4.length).toBeLessThanOrEqual(v2.length + 10);
		// Words 5 and 6 add the reading that ends the cleanup and what is left to it: about 15 tokens a line.
		const v6 = cleanupWords({ soft: 0.9, compactsAt: 0.95, repeat: true, words: 6, cleanup: { ...NO_CLEANUP, phase: "on", reading: 990_000 } }, 1_050_000);
		expect(v6?.length).toBeLessThanOrEqual(v4.length + 60);
		expect(CLEANUP_POLICY.length).toBeLessThanOrEqual(1_400);
	});
});

describe("words 7: the line right after an edit", () => {
	const limits = (extra: Partial<LineLimits> = {}): LineLimits => ({ soft: 0.8, compactsAt: 0.95, repeat: true, words: METER_WORDS, ...extra });
	const on = { ...NO_CLEANUP, phase: "on" as const, reading: 187_000, edited: 24_000 };
	const line = (now: { tokens: number; margin: number }, softLimit: LineLimits, contextTokens: number | null = 187_000) =>
		formatMeter({ message: 3, call: 5, contextTokens, contextWindow: 200_000, costUsd: null } as never, softLimit, null, { text: "time 09:00:00", day: "2026-12-22", turnAt: 0, now });
	const batch = "before more work, one large batch of context_edit/context_fold on stale bulky output and finished topics";

	it("says what the context holds now, what is free, the older confirmed reading, and how far the target is", () => {
		expect(line({ tokens: 163_000, margin: 1_840 }, limits({ cleanup: on }))).toBe(
			`[dev3 meter] message 3 · call 5 · context now ~163k of 200k tokens, estimated after your edits ±1.9k · ~37.0k free · last confirmed, before them: 187k · time 09:00:00 · over the 160k soft limit, pi compacts at 190k: cleanup on until a reply reads 80.0k or less: ~83.0k to go by this estimate: ${batch}`,
		);
	});

	it("asks for no more once the target is reached or within the error, and leaves the end to the reading", () => {
		const reached = line({ tokens: 70_000, margin: 2_000 }, limits({ cleanup: on }));
		expect(reached).toContain("reached by this estimate, the next reply confirms it; clear nothing more before that, carry on");
		expect(reached).not.toContain(batch);
		const near = line({ tokens: 81_000, margin: 2_000 }, limits({ cleanup: on }));
		expect(near).toContain("this estimate is about there, within its error: the next reply tells; clear nothing more before that, carry on");
		expect(near).not.toContain(batch);
	});

	it("names the target for a cleanup the agent does on its own below the soft limit, without asking for one", () => {
		const own = line({ tokens: 95_000, margin: 1_000 }, limits(), 120_000);
		expect(own).toMatch(/ · cleanup target 80\.0k: ~15\.0k to go by this estimate$/);
		expect(line({ tokens: 60_000, margin: 1_000 }, limits(), 120_000)).toMatch(/ · cleanup target 80\.0k: reached by this estimate, the next reply confirms it$/);
	});

	it("says when there is no confirmed reading at all", () => {
		expect(line({ tokens: 60_000, margin: 12_000 }, limits(), null)).toContain("±12.0k · ~140k free · no confirmed reading yet");
	});

	it("measures to the model's own target where it names one, with its points in tokens", () => {
		const own = limits({ soft: 350 / 600, compactsAt: 400 / 600, target: 160 / 600, cleanup: { ...on, reading: 372_000 } });
		const words = (tokens: number) => cleanupWords(own, 600_000, { tokens, margin: 2_000 });
		expect(words(355_000)).toContain("over the 350k soft limit, pi compacts at 400k: cleanup on until a reply reads 160k or less: ~195k to go by this estimate");
		expect(words(150_000)).toContain("160k or less: reached by this estimate");
	});

	it("leaves a line written with earlier words as it was: the projection changes only lines of version 7", () => {
		const v6 = limits({ words: 6, cleanup: on });
		expect(cleanupWords(v6, 200_000, { tokens: 163_000, margin: 1_000 })).toBe(cleanupWords(v6, 200_000));
	});
});

describe("words 8: the size the agent is told, in tokens and against the user's own limits", () => {
	const PRICING: MeterPricing = { subscriptions: new Set(), subagentTool: null };
	const CLAUDE = "anthropic/claude-opus-5-6";
	const SET = { target: 100_000, cleanup: 550_000, compact: 600_000, ceiling: 1_000_000 };
	/** The limits a turn records for a set, as `turn.ts` builds them: on a window of the set's ceiling. */
	const recorded = (budget: HarnessContextBudget | null, window: number, key = CLAUDE): { limits: SoftLimit; window: number } => {
		if (!budget) {
			const { soft, hard, target } = limitsOnWindow(limitsForModel({}, key, { contextWindow: window }), window);
			const limits: SoftLimit = { soft, compactsAt: hard, ...(target !== undefined ? { target } : {}) };
			return { window, limits: { ...limits, points: tokenPoints(limits, window, contextPoints({}, key, window, { off: false, reserve: null }).compactAt) } };
		}
		const acting = budgetOnModel(budget, modelContext({}, key, { window, chatgptAstra: false, pi: { off: false, reserve: null } }));
		const { soft, hard, target } = limitsOfBudget(acting);
		const limits: SoftLimit = { soft, compactsAt: hard, target };
		return { window: acting.ceiling, limits: { ...limits, points: tokenPoints(limits, acting.ceiling, acting.compactAt) } };
	};
	const chat = () => {
		const branch: { type: string; message?: MeterMessage; customType?: string; data?: unknown }[] = [];
		const manager = { getBranch: () => branch, appendCustomEntry: (customType: string, data?: unknown) => String(branch.push({ type: "custom", customType, data })) };
		const context: MeterMessage[] = [];
		const add = (message: MeterMessage) => (context.push(message), branch.push({ type: "message", message }));
		/** One turn: its limits, a message, and one reply reading `totalTokens`; the lines of the call after it. */
		return (limits: ReturnType<typeof recorded>, totalTokens: number): string[] => {
			recordMeterLimits(manager, limits.limits, limits.limits);
			add({ role: "user", timestamp: context.length + 1 });
			add({ role: "assistant", timestamp: context.length + 1, stopReason: "toolUse", provider: "a", usage: { totalTokens } });
			return withMeters(context, [], limits.window, PRICING, limitsAtLines(branch as never, context, limits.limits, limits.window)).flatMap((m) => (m.role === "custom" ? [(m as { content: string }).content.replace(/^.* · context/, "context")] : []));
		};
	};
	const last = (lines: string[]) => lines[lines.length - 1];

	it("names a limit below the window as the whole, and the user's own points as they set them", () => {
		const turn = chat();
		const limits = recorded(SET, 1_000_000);
		expect(limits.limits.points).toEqual({ full: 600_000, soft: 550_000, target: 100_000, compactsAt: 600_000 });
		expect(last(turn(limits, 281_000))).toBe("context 281k of 600k tokens");
		expect(last(turn(limits, 549_999))).toBe("context 550k of 600k tokens");
		expect(last(turn(limits, 550_000))).toMatch(/^context 550k of 600k tokens · over the 550k soft limit, pi compacts at 600k: cleanup on until the context reads 100k or less, 450k to go: /);
		expect(last(turn(limits, 283_000))).toMatch(/^context 283k of 600k tokens · cleanup on until the context reads 100k or less, 183k to go: /);
		expect(last(turn(limits, 100_000))).toBe("context 100k of 600k tokens · cleanup done, target 100k reached");
	});

	it("counts to where the chat really compacts when a limit lies above the window or none is set, and to the window without compaction", () => {
		const small = recorded(SET, 200_000);
		expect(small.limits.points).toEqual({ full: 183_616, soft: 160_000, target: 80_000, compactsAt: 183_616 });
		expect(last(chat()(small, 50_000))).toBe("context 50.0k of 184k tokens");
		// dev3's own defaults count the same way, whether they come from percents or from a model family.
		expect(last(chat()(recorded(null, 200_000), 50_000))).toBe("context 50.0k of 184k tokens");
		expect(last(chat()(recorded(null, 1_000_000), 50_000))).toBe("context 50.0k of 600k tokens");
		expect(last(chat()(recorded(null, 1_050_000, "openrouter/openai/gpt-astra"), 50_000))).toBe("context 50.0k of 300k tokens");
		expect(fullTokens(200_000, null)).toBe(200_000);
	});

	it("uses a limit changed in mid-chat from the next turn on, and keeps every line already sent", () => {
		const turn = chat();
		const sent = turn(recorded(SET, 1_000_000), 281_000);
		const after = turn(recorded({ ...SET, cleanup: 250_000, compact: 400_000 }, 1_000_000), 283_000);
		expect(after.slice(0, sent.length - 1)).toEqual(sent.slice(0, -1));
		expect(last(after)).toMatch(/^context 283k of 400k tokens · over the 250k soft limit, pi compacts at 400k: /);
	});

	it("leaves the lines of an open chat from before the update as they were sent", () => {
		const branch: { type: string; message?: MeterMessage; customType?: string; data?: unknown }[] = [];
		const manager = { getBranch: () => branch, appendCustomEntry: (customType: string, data?: unknown) => String(branch.push({ type: "custom", customType, data })) };
		const { limits } = recorded(SET, 1_000_000);
		branch.push({ type: "custom", customType: LIMITS_ENTRY_TYPE, data: { soft: 0.55, compactsAt: 0.6, target: 0.1, window: 1_000_000, repeat: true, words: 7, before: { soft: 0.6, compactsAt: 0.85 } } });
		const context: MeterMessage[] = [{ role: "user", timestamp: 1 }, { role: "assistant", timestamp: 2, stopReason: "toolUse", provider: "a", usage: { totalTokens: 560_000 } }, { role: "toolResult", timestamp: 3 }];
		branch.push(...context.map((message) => ({ type: "message", message })));
		const read = () => withMeters(context, [], 1_000_000, PRICING, limitsAtLines(branch as never, context, limits, 1_000_000)).flatMap((m) => (m.role === "custom" ? [(m as { content: string }).content] : []));
		const sent = read();
		expect(sent[1]).toContain("context 560k of 1.0M tokens (56%) · over the 55% soft limit (550k), pi compacts at 60% (600k): cleanup on until the context reads 10% (100k) or less");
		const reply: MeterMessage = { role: "assistant", timestamp: 4, stopReason: "stop", provider: "a", usage: { totalTokens: 570_000 } };
		context.push(reply);
		branch.push({ type: "message", message: reply });
		recordMeterLimits(manager, limits, limits);
		const now = read();
		expect(now.slice(0, 2)).toEqual(sent);
		expect(now[2]).toContain("context 570k of 600k tokens · over the 550k soft limit");
	});
});
