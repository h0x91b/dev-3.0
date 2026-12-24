import { describe, expect, it } from "vitest";
import {
	actingBudget,
	activeBudget,
	answerReserve,
	astraMost,
	budgetOnModel,
	budgetPreview,
	budgetProblems,
	type HarnessContextBudget,
	limitsOfBudget,
	modelContext,
	parseContextBudget,
	startingBudget,
} from "../../../shared/harness-context-budget";
import { CHATGPT_ASTRA_WINDOW } from "../../../shared/harness-context-limits";

type Pi = { off: boolean; reserve: number | null };
const NO_PI: Pi = { off: false, reserve: null };
const ASTRA = "openai-codex/gpt-6.3-astra";
const SET: HarnessContextBudget = { target: 160_000, cleanup: 350_000, compact: 400_000, ceiling: 600_000 };
const astra = (pi = NO_PI) => modelContext(null, ASTRA, { window: CHATGPT_ASTRA_WINDOW, chatgptAstra: true, most: 872_000, mostFrom: "listed", pi });
const plain = (window: number, pi = NO_PI) => modelContext(null, "anthropic/claude", { window, chatgptAstra: false, pi });

describe("standard numbers", () => {
	it("are the four Astra points on a ChatGPT sign-in", () => {
		expect(startingBudget(astra())).toEqual(SET);
	});

	it("are the model's own percents elsewhere", () => {
		const other = modelContext(null, "openai/gpt-6.2-sol", { window: 1_000_000, chatgptAstra: false, pi: NO_PI });
		expect(startingBudget(other)).toEqual({ target: 400_000, cleanup: 800_000, compact: 950_000, ceiling: 1_000_000 });
	});

	it("are the four Claude points on a 1M window, also as what acts without a set, and percents under it", () => {
		const claude = { target: 100_000, cleanup: 550_000, compact: 600_000, ceiling: 1_000_000 };
		expect(startingBudget(plain(1_000_000))).toEqual(claude);
		expect(actingBudget(null, plain(1_000_000))).toEqual({ ...claude, compactAt: 600_000, adjusted: {} });
		expect(startingBudget(plain(200_000))).toEqual({ target: 80_000, cleanup: 160_000, compact: 183_616, ceiling: 200_000 });
		expect([599_999, 600_000, 549_999, 550_000].map((tokens) => budgetPreview(actingBudget(null, plain(1_000_000)), tokens))).toEqual(["cleanup", "compact", null, "cleanup"]);
	});

	it("leave compaction to the account's pi settings while nothing is set, later than the standard too", () => {
		expect(actingBudget(null, astra({ off: false, reserve: 20_000 })).compactAt).toBe(580_000);
		expect(actingBudget(null, astra({ off: true, reserve: null })).compactAt).toBeNull();
	});

	it("start the editor from numbers it could save, whatever pi's reserve", () => {
		for (const reserve of [0, 1_000, 250_000]) expect(budgetProblems(startingBudget(astra({ off: false, reserve })))).toEqual({});
	});
});

it("tells whether percents the user saved decide a model's numbers", () => {
	const saved = (setting: object, key: string, window: number) => modelContext(setting, key, { window, chatgptAstra: false, pi: NO_PI }).saved;
	const account = { soft: 0.7, hard: 0.9 };
	const [CLAUDE, WIDE_ASTRA] = ["anthropic/claude-opus-5-6", "openrouter/openai/gpt-astra"];
	expect([saved({}, CLAUDE, 1_000_000), saved({ models: { "openai/x": account } }, CLAUDE, 1_000_000)]).toEqual([undefined, undefined]);
	expect([saved(account, CLAUDE, 1_000_000), saved(account, "openai/x", 272_000), saved({ models: { [CLAUDE]: account } }, CLAUDE, 1_000_000)]).toEqual([true, true, true]);
	// GPT Astra's token limits replace the account's percents, so nothing saved acts there.
	expect(saved(account, WIDE_ASTRA, 1_050_000)).toBeUndefined();
});

describe("budgetOnModel", () => {
	it("leaves a set that fits untouched", () => {
		expect(budgetOnModel(SET, astra())).toEqual({ ...SET, compactAt: 400_000, adjusted: {} });
	});

	it("runs a smaller model on its own standard and names its window as the reason", () => {
		expect(budgetOnModel(SET, plain(200_000))).toEqual({
			target: 80_000,
			cleanup: 160_000,
			compact: 183_616,
			ceiling: 200_000,
			compactAt: 183_616,
			adjusted: { target: "window", cleanup: "window", compact: "window", ceiling: "window" },
		});
	});

	it("keeps lower numbers of the user's on a smaller model", () => {
		expect(budgetOnModel({ target: 30_000, cleanup: 60_000, compact: 90_000, ceiling: 600_000 }, plain(200_000))).toMatchObject({ target: 30_000, cleanup: 60_000, compact: 90_000, ceiling: 200_000, adjusted: { ceiling: "window" } });
	});

	it("caps a ceiling above what the provider took", () => {
		expect(budgetOnModel({ ...SET, ceiling: 700_000 }, { ...astra(), ...astraMost(872_000, 500_000) })).toMatchObject({ compact: 400_000, ceiling: 500_000, adjusted: { ceiling: "refused" } });
	});

	it("lets the account's pi reserve compact earlier, never later than chosen", () => {
		expect(budgetOnModel(SET, astra({ off: false, reserve: 250_000 }))).toMatchObject({ cleanup: 315_000, compact: 350_000, compactAt: 350_000, adjusted: { cleanup: "pi", compact: "pi" } });
		expect(budgetOnModel(SET, astra({ off: false, reserve: 1_000 }))).toMatchObject({ compactAt: 400_000, adjusted: {} });
	});

	it("keeps the answer's reserve against a small pi one", () => {
		expect(budgetOnModel({ ...SET, compact: 583_616 }, astra({ off: false, reserve: 1 })).compactAt).toBe(600_000 - answerReserve(600_000));
	});

	it("respects compaction switched off in pi", () => {
		expect(budgetOnModel(SET, astra({ off: true, reserve: null }))).toMatchObject({ compact: 400_000, compactAt: null });
	});

	it("keeps the strict order on any window with any reserve", () => {
		const sets = [SET, { target: 10_000, cleanup: 10_001, compact: 40_000, ceiling: 60_000 }, { target: 390_000, cleanup: 399_999, compact: 400_000, ceiling: 10_000_000 }];
		for (const set of sets)
			for (const window of [1, 3, 4, 100, 1_000, 8_192, 32_000, 40_001, 128_000, 416_384, 2_000_000])
				for (const reserve of [null, 0, 1, 16_384, 100_000, 599_999, 5_000_000]) {
					const acting = budgetOnModel(set, plain(window, { off: false, reserve }));
					const context = `${JSON.stringify(acting)} on ${window} with ${reserve}`;
					expect([acting.target, acting.cleanup, acting.compact, acting.ceiling].every((value, index, all) => Number.isInteger(value) && value > (index === 0 ? 0 : all[index - 1])), context).toBe(true);
					expect(acting.compact, context).toBeLessThanOrEqual(set.compact);
				}
	});
});

describe("saving", () => {
	it("accepts the standard set and refuses each broken one, on the field it is about", () => {
		expect(budgetProblems(SET)).toEqual({});
		expect(budgetProblems({ ...SET, target: 350_000 })).toEqual({ target: { kind: "below", field: "cleanup" } });
		expect(budgetProblems({ ...SET, cleanup: 400_000 })).toEqual({ cleanup: { kind: "below", field: "compact" } });
		expect(budgetProblems({ ...SET, ceiling: 416_383 })).toEqual({ compact: { kind: "reserve", tokens: 16_384 } });
		expect(budgetProblems({ ...SET, ceiling: 416_384 })).toEqual({});
		expect(budgetProblems({ ...SET, target: 1.5 })).toEqual({ target: { kind: "number" } });
	});

	it("reads anything damaged as not set", () => {
		for (const bad of [null, 5, [], {}, { ...SET, cleanup: "350000" }, { ...SET, target: 500_000 }]) expect(parseContextBudget(bad)).toBeNull();
		expect(parseContextBudget({ ...SET, extra: 1 })).toEqual(SET);
	});

	it("puts a chat's own set over the shared one", () => {
		const chat = { ...SET, compact: 380_000 };
		expect(activeBudget({ shared: SET, chat })).toBe(chat);
		expect(activeBudget({ shared: SET, chat: null })).toBe(SET);
	});
});

it("previews what the next message meets", () => {
	const acting = budgetOnModel(SET, astra());
	expect([null, 349_999, 350_000, 400_000].map((tokens) => budgetPreview(acting, tokens))).toEqual([null, null, "cleanup", "compact"]);
});

it("turns into limits that act at the very tokens", () => {
	const limits = limitsOfBudget(budgetOnModel(SET, astra()));
	expect(limits.hardTokens).toBe(400_000);
	expect(350_000 / 600_000 >= limits.soft && 349_999 / 600_000 < limits.soft).toBe(true);
});
