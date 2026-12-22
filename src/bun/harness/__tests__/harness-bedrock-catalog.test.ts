import { describe, expect, it, vi } from "vitest";
import { applyBedrockFloor, BEDROCK_PROVIDER, bedrockProviderModels } from "../bedrock-catalog";

const builtin = [
	{ id: "global.openai.gpt-6.2-astra", name: "GPT-6.2 Astra (Global)", contextWindow: 1_050_000, input: ["text", "image"] },
	{ id: "global.openai.gpt-6.2-sol", name: "GPT-6.2 Sol (Global)", contextWindow: 400_000 },
];

describe("bedrockProviderModels", () => {
	it("adds GPT-6.3 Astra as a copy of its 6.2 sibling", () => {
		const models = bedrockProviderModels(builtin);
		expect(models?.map((model) => model.id)).toEqual([...builtin.map((model) => model.id), "global.openai.gpt-6.3-astra"]);
		expect(models?.[models.length - 1]).toEqual({ ...builtin[0], id: "global.openai.gpt-6.3-astra", name: "GPT-6.3 Astra (Global)" });
	});

	it("changes nothing once pi ships the model, or without the sibling to copy", () => {
		expect(bedrockProviderModels([...builtin, { id: "global.openai.gpt-6.3-astra", name: "x" }])).toBeNull();
		expect(bedrockProviderModels([builtin[1]])).toBeNull();
		expect(bedrockProviderModels([])).toBeNull();
	});
});

describe("applyBedrockFloor", () => {
	it("registers the extended list on the Bedrock provider only", () => {
		const registerProvider = vi.fn();
		const getModels = vi.fn(() => builtin);
		applyBedrockFloor({ getModels, registerProvider });
		expect(getModels).toHaveBeenCalledWith(BEDROCK_PROVIDER);
		expect(registerProvider).toHaveBeenCalledWith(BEDROCK_PROVIDER, { models: expect.arrayContaining([expect.objectContaining({ id: "global.openai.gpt-6.3-astra" })]) });
	});

	it("leaves the provider untouched when nothing is missing", () => {
		const registerProvider = vi.fn();
		applyBedrockFloor({ getModels: () => [], registerProvider });
		expect(registerProvider).not.toHaveBeenCalled();
	});
});
