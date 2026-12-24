import { describe, expect, it } from "vitest";
import { findModel, type NamedModel } from "../subagent-model-name";

const model = (provider: string, id: string, name: string, rest: Partial<Omit<NamedModel, "option">> = {}): NamedModel => ({ option: { provider, id, name }, payment: "subscription", chosen: false, ...rest });
const MODELS = [
	model("anthropic", "claude-opus-5-5", "Claude Opus 5.5"),
	model("anthropic", "claude-opus-5-6", "Claude Opus 5.6"),
	model("anthropic", "claude-opus-5-6-20261201", "Claude Opus 5.6"),
	model("anthropic", "claude-haiku-5-5", "Claude Haiku 5.5"),
	model("openai-codex", "gpt-6.1-luna", "GPT-6.1 Luna"),
	model("openai-codex", "gpt-6.1-luna-mini", "GPT-6.1 Luna Mini"),
	model("openai-codex", "gpt-6.1-terra", "GPT-6.1 Terra"),
	model("openai-codex", "gpt-6.2-sol", "GPT-6.2 Sol"),
];
const id = (name: string, models = MODELS) => {
	const found = findModel(name, models);
	return found.ok ? found.model.option.id : found.why;
};

describe("a model the user named loosely", () => {
	it.each([
		["luna-6.1", "gpt-6.1-luna"],
		["Luna 6.1", "gpt-6.1-luna"],
		["gpt-6.1-luna", "gpt-6.1-luna"],
		["luna", "gpt-6.1-luna"],
		["luna mini", "gpt-6.1-luna-mini"],
		["openai-codex/gpt-6.1-terra", "gpt-6.1-terra"],
		["opus", "claude-opus-5-6"],
		["opus 5.5", "claude-opus-5-5"],
		["claude opus", "claude-opus-5-6"],
		["opus-5-6-20261201", "claude-opus-5-6-20261201"],
	])("%s is %s", (name, expected) => {
		expect(id(name)).toBe(expected);
	});

	it.each([["gpt", "ambiguous"], ["claude", "ambiguous"], ["luna-6.2", "unknown"], ["opus 4", "unknown"], ["gemini", "unknown"], ["???", "unknown"]])("%s names none: %s", (name, why) => {
		expect(id(name)).toBe(why);
	});

	it("lists the close ones, nearest first", () => {
		const found = findModel("luna-6.2", MODELS);
		expect(!found.ok && found.close.slice(0, 2).map((option) => option.id)).toEqual(["gpt-6.1-luna", "gpt-6.1-luna-mini"]);
	});

	it("takes the newest version on the account the user chose, not on another", () => {
		const models = [model("anthropic", "claude-opus-5-5", "Claude Opus 5.5", { chosen: true }), model("anthropic", "claude-opus-5-6", "Claude Opus 5.6")];
		expect(id("opus", models)).toBe("claude-opus-5-5");
	});

	it("prefers the subscription over a key that serves the same model, and asks between two bills", () => {
		const paid = model("openrouter", "claude-opus-5-6", "Claude Opus 5.6", { payment: "api" });
		const found = findModel("opus 5.6", [paid, MODELS[1]]);
		expect(found.ok && found.model.option.provider).toBe("anthropic");
		expect(id("opus 5.6", [paid, { ...paid, option: { ...paid.option, provider: "anthropic" } }])).toBe("ambiguous");
	});
});
