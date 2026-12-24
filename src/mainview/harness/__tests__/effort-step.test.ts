import { describe, expect, it } from "vitest";
import { defaultEffortOf, type HarnessThinkingLevel } from "../../../shared/harness-conversation";
import { mustPickModel, nextModelOf, stepEffort } from "../effort-step";

const LEVELS: HarnessThinkingLevel[] = ["high", "off", "medium", "xhigh", "low"];

describe("stepEffort", () => {
	it("steps one level in the model's own order and never wraps", () => {
		expect(stepEffort(LEVELS, "medium", null, 1)).toBe("high");
		expect(stepEffort(LEVELS, "high", null, 1)).toBe("xhigh");
		expect(stepEffort(LEVELS, "xhigh", null, 1)).toBeUndefined();
		expect(stepEffort(LEVELS, "off", null, -1)).toBeUndefined();
		expect(stepEffort(LEVELS, "low", null, -1)).toBe("off");
	});

	it("steps from what Default runs when there is no pick, or a pick the model lacks", () => {
		expect(stepEffort(LEVELS, null, "medium", 1)).toBe("high");
		expect(stepEffort(LEVELS, "minimal", "medium", -1)).toBe("low");
		expect(stepEffort(LEVELS, null, "xhigh", 1)).toBeUndefined();
	});

	it("has nothing to step without levels or a known base", () => {
		expect(stepEffort([], "medium", "medium", 1)).toBeUndefined();
		expect(stepEffort(LEVELS, null, null, 1)).toBeUndefined();
	});
});

describe("defaultEffortOf", () => {
	const model = { provider: "fake", id: "m", thinkingLevels: ["off", "low", "high"] as HarnessThinkingLevel[] };

	it("takes the model's setting, then the account's, then pi's medium, clamped the way pi clamps", () => {
		expect(defaultEffortOf(model, { global: "off", models: { "fake/m": "low" } })).toBe("low");
		expect(defaultEffortOf(model, { global: "off", models: {} })).toBe("off");
		expect(defaultEffortOf(model, undefined)).toBe("high");
		expect(defaultEffortOf({ ...model, thinkingLevels: [] }, undefined)).toBeNull();
		expect(defaultEffortOf(undefined, undefined)).toBeNull();
	});
});

describe("nextModelOf", () => {
	const models = [
		{ provider: "fake", id: "first", name: "First", isDefault: true as const },
		{ provider: "fake", id: "second", name: "Second" },
	];
	it("is the pick, else the account's marked default, else nothing", () => {
		expect(nextModelOf({ accountId: "a", model: { provider: "fake", id: "second" }, thinkingLevel: null }, models, null)?.id).toBe("second");
		expect(nextModelOf({ accountId: "a", model: null, thinkingLevel: null }, models, null)?.id).toBe("first");
		expect(nextModelOf(null, models, null)).toBeUndefined();
	});

	it("asks for a pick only when the account's models are known and none is its default", () => {
		const none = [{ provider: "anthropic", id: "claude-fable-5-2", name: "Claude Fable 5.2" }];
		const onDefault = { accountId: "a", model: null, thinkingLevel: null };
		expect(nextModelOf(onDefault, none, null)).toBeUndefined();
		expect(mustPickModel(onDefault, none)).toBe(true);
		expect(mustPickModel({ ...onDefault, model: none[0] }, none)).toBe(false);
		expect([null, [], models].map((list) => mustPickModel(onDefault, list))).toEqual([false, false, false]);
	});
});
