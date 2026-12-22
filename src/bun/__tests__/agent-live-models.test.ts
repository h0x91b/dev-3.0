import { describe, expect, it } from "vitest";
import {
	dev3DefaultModel,
	dev3ModelOrder,
	findAgentConfig,
	liveModelConfigId,
	parseLiveModelConfigId,
	sortLiveModelsNewestFirst,
	withLiveModelConfigs,
	withSelectedLiveConfig,
	type LiveModel,
} from "../../shared/agent-live-models";
import type { CodingAgent } from "../../shared/types";

const agent: CodingAgent = {
	id: "builtin-omp",
	name: "Oh My Pi",
	baseCommand: "omp",
	configurations: [
		{ id: "omp-default", name: "Default" },
		{ id: "omp-yolo-high", name: "Bypass (High)", modeLabel: "Bypass · High", permissionMode: "bypassPermissions" },
		{ id: "pinned", name: "Pinned", model: "x/y" },
	],
	defaultConfigId: "omp-default",
};

const model = (provider: string, id: string, name = id): LiveModel => ({ selector: `${provider}/${id}`, provider, id, name });

describe("live model config ids", () => {
	it("round-trips a preset id and a selector with slashes and colons", () => {
		const id = liveModelConfigId("omp-default", "amazon-bedrock/anthropic.claude-x-v1:0");
		expect(parseLiveModelConfigId(id)).toEqual({ presetId: "omp-default", selector: "amazon-bedrock/anthropic.claude-x-v1:0" });
		expect(parseLiveModelConfigId("omp-default")).toBeNull();
	});

	it("resolves a live id to its preset with the model swapped in", () => {
		const config = findAgentConfig(agent, liveModelConfigId("omp-yolo-high", "openai-codex/gpt-6.1-sol"));
		expect(config).toMatchObject({ model: "openai-codex/gpt-6.1-sol", permissionMode: "bypassPermissions", modeLabel: "Bypass · High" });
	});

	it("refuses a live id over a preset that already pins a model, or an unknown preset", () => {
		expect(findAgentConfig(agent, liveModelConfigId("pinned", "a/b"))).toBeUndefined();
		expect(findAgentConfig(agent, liveModelConfigId("nope", "a/b"))).toBeUndefined();
	});
});

describe("withLiveModelConfigs", () => {
	it("offers every model-free preset under each model, in the given order", () => {
		const expanded = withLiveModelConfigs(agent, [model("openai-codex", "gpt-6.1-sol", "GPT-6.1 Sol")]);
		const live = expanded.configurations.slice(agent.configurations.length);
		expect(live.map((c) => c.id)).toEqual([
			"omp-default|model=openai-codex/gpt-6.1-sol",
			"omp-yolo-high|model=openai-codex/gpt-6.1-sol",
		]);
		expect(new Set(live.map((c) => c.groupLabel))).toEqual(new Set(["GPT-6.1 Sol"]));
	});

	it("names the provider when two providers serve a model under one name", () => {
		const expanded = withLiveModelConfigs(agent, [model("openai-codex", "gpt-6-sol", "GPT-6 Sol"), model("github-copilot", "gpt-6-sol", "GPT-6 Sol")]);
		const labels = new Set(expanded.configurations.map((c) => c.groupLabel).filter(Boolean));
		expect(labels).toEqual(new Set(["GPT-6 Sol · openai-codex", "GPT-6 Sol · github-copilot"]));
	});

	it("keeps a selected live model visible before the list arrives", () => {
		const id = liveModelConfigId("omp-default", "openai-codex/gpt-6-luna");
		expect(withSelectedLiveConfig(agent, id).configurations.some((c) => c.id === id)).toBe(true);
		expect(withSelectedLiveConfig(agent, "omp-default")).toBe(agent);
	});
});

describe("sortLiveModelsNewestFirst", () => {
	it("orders by version inside a family, so a model dev3 never dated still leads", () => {
		const sorted = sortLiveModelsNewestFirst([
			model("openai-codex", "gpt-5.6-luna"),
			model("openai-codex", "gpt-6.1-sol"),
			model("openai-codex", "gpt-7-sol"),
			model("openai-codex", "gpt-6-astra"),
		]);
		expect(sorted.map((m) => m.id)).toEqual(["gpt-7-sol", "gpt-6.1-sol", "gpt-6-astra", "gpt-5.6-luna"]);
	});

	it("puts the family with the newest known release first", () => {
		const sorted = sortLiveModelsNewestFirst([model("cursor", "claude-opus-4-7[1m]"), model("cursor", "claude-haiku-5-5")]);
		expect(sorted[0].id).toBe("claude-haiku-5-5");
	});

	it("leads a Bedrock model with its global profile and puts the bare foundation-model id last", () => {
		const sorted = sortLiveModelsNewestFirst([
			model("amazon-bedrock", "anthropic.claude-opus-5-5"),
			model("amazon-bedrock", "au.anthropic.claude-opus-5-5"),
			model("amazon-bedrock", "eu.anthropic.claude-opus-5-5"),
			model("amazon-bedrock", "global.anthropic.claude-opus-5"),
			model("amazon-bedrock", "global.anthropic.claude-opus-5-5"),
			model("amazon-bedrock", "us.anthropic.claude-opus-5-5"),
		]);
		expect(sorted.map((m) => m.id)).toEqual([
			"global.anthropic.claude-opus-5-5",
			"us.anthropic.claude-opus-5-5",
			"eu.anthropic.claude-opus-5-5",
			"au.anthropic.claude-opus-5-5",
			"anthropic.claude-opus-5-5",
			"global.anthropic.claude-opus-5",
		]);
	});

	it("dates a Bedrock profile by the model it serves", () => {
		const sorted = sortLiveModelsNewestFirst([
			model("amazon-bedrock", "global.anthropic.claude-opus-4-7"),
			model("amazon-bedrock", "amazon.nova-2-lite-v1:0"),
			model("amazon-bedrock", "global.anthropic.claude-haiku-5-5"),
		]);
		expect(sorted[0].id).toBe("global.anthropic.claude-haiku-5-5");
	});

	it("dates a Bedrock profile whose model dev3 keys with the [1m] suffix", () => {
		const sorted = sortLiveModelsNewestFirst([
			model("amazon-bedrock", "global.anthropic.claude-haiku-5-5"),
			model("amazon-bedrock", "global.anthropic.claude-opus-5-5"),
			model("amazon-bedrock", "global.anthropic.claude-sonnet-5-5"),
			model("amazon-bedrock", "global.anthropic.claude-fable-5-2"),
			model("amazon-bedrock", "global.anthropic.claude-opus-4-7"),
		]);
		expect(sorted[0].id).toBe("global.anthropic.claude-fable-5-2");
		const opus = sortLiveModelsNewestFirst([model("amazon-bedrock", "global.anthropic.claude-sonnet-5"), model("amazon-bedrock", "global.anthropic.claude-opus-5-5")]);
		expect(opus[0].id).toBe("global.anthropic.claude-opus-5-5");
	});
});

describe("dev3ModelOrder and the Opus 5.6 default", () => {
	const m = (provider: string, id: string) => ({ selector: `${provider}/${id}`, provider, id, name: id });
	const claude = [m("anthropic", "claude-fable-5-2"), m("anthropic", "claude-opus-5-5"), m("anthropic", "claude-sonnet-5-5"), m("anthropic", "claude-opus-5-6")];
	const head = (models: ReturnType<typeof m>[], startup: { provider: string; id: string } | null = null) => dev3ModelOrder(models, startup)[0].selector;

	const unlisted = <T extends object>(model: T) => ({ ...model, unlisted: true as const });

	it("leads a Claude account with Opus 5.6, and with Opus 5.5 where 5.6 is not offered", () => {
		expect(head(claude)).toBe("anthropic/claude-opus-5-6");
		expect(head(claude.slice(0, 3))).toBe("anthropic/claude-opus-5-5");
		expect(head([...claude.slice(0, 3), unlisted(claude[3])])).toBe("anthropic/claude-opus-5-5");
	});

	it("has no default where the account offers neither Opus, and moves to no other model or provider", () => {
		const neither = [claude[0], unlisted(claude[1]), claude[2]];
		expect(dev3DefaultModel(neither, null)).toBeNull();
		expect(dev3DefaultModel([claude[0], claude[2]], null)).toBeNull();
		expect(dev3DefaultModel([...neither, m("openai", "gpt-5")], null)).toBeNull();
		expect(dev3ModelOrder(neither, null)).toHaveLength(3);
	});

	it("takes Fable only as the account's own startup model, and leaves Bedrock's order alone", () => {
		expect(head(claude, { provider: "anthropic", id: "claude-fable-5-2" })).toBe("anthropic/claude-fable-5-2");
		const bedrock = [m("amazon-bedrock", "global.anthropic.claude-opus-5-5"), m("amazon-bedrock", "global.anthropic.claude-fable-5-2")];
		expect(head(bedrock)).toBe("amazon-bedrock/global.anthropic.claude-fable-5-2");
	});

	it("keeps the account's own startup model first", () => {
		expect(head(claude, { provider: "anthropic", id: "claude-sonnet-5-5" })).toBe("anthropic/claude-sonnet-5-5");
	});

	it("keeps the default of an account that also holds another provider, and loses no model", () => {
		for (const other of [m("openai-codex", "gpt-6.3-astra"), m("amazon-bedrock", "global.openai.gpt-6.3-astra")]) {
			const ordered = dev3ModelOrder([...claude, other], null);
			expect(ordered.slice(0, 2).map((model) => model.selector)).toEqual([other.selector, "anthropic/claude-opus-5-6"]);
			expect(ordered).toHaveLength(5);
		}
	});
});
