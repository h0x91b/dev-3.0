import { describe, expect, it } from "vitest";
import { buildProviderEnv, mapModelForProvider, providerPinnedModel } from "../../shared/llm-provider";
import { type BedrockGeo, LLM_PROVIDER } from "../../shared/types";

describe("mapModelForProvider", () => {
	it("maps aliases and shorthands to a Bedrock profile, global by default, geo-prefixed, preserving [1m]", () => {
		const cases: Array<[model: string, geo: BedrockGeo | undefined, expected: string]> = [
			["claude-opus-4-8[1m]", undefined, "global.anthropic.claude-opus-4-8[1m]"],
			["claude-opus-4-8[1m]", "us", "us.anthropic.claude-opus-4-8[1m]"],
			["sonnet", "eu", "eu.anthropic.claude-sonnet-4-6"],
			["claude-opus-4-8", "jp", "jp.anthropic.claude-opus-4-8"],
			["sonnet", undefined, "global.anthropic.claude-sonnet-4-6"],
			["claude-opus-5[1m]", undefined, "global.anthropic.claude-opus-5[1m]"],
			["claude-opus-5", undefined, "global.anthropic.claude-opus-5"],
			["opus", undefined, "global.anthropic.claude-opus-5"],
		];
		for (const [model, geo, expected] of cases) {
			expect(mapModelForProvider(model, LLM_PROVIDER.BedrockClaude, geo), `${model} @ ${geo ?? "default"}`).toBe(expected);
		}
	});
});

describe("providerPinnedModel (bedrock-codex)", () => {
	it("maps a codex alias to a <geo>.openai.<family> inference profile, global by default", () => {
		// Bedrock Runtime rejects the bare `openai.<family>` id ("on-demand
		// throughput isn't supported"); the profile form was verified live 2026-09-09.
		expect(providerPinnedModel(LLM_PROVIDER.BedrockCodex, undefined, "gpt-6-astra")).toBe("global.openai.gpt-6-astra");
		expect(providerPinnedModel(LLM_PROVIDER.BedrockCodex, undefined, "gpt-5.6-sol")).toBe("global.openai.gpt-5.6-sol");
		expect(providerPinnedModel(LLM_PROVIDER.BedrockCodex, { "bedrock-codex": { geo: "us" } }, "gpt-5.6-sol")).toBe("us.openai.gpt-5.6-sol");
	});
});

describe("buildProviderEnv", () => {
	it("bedrock: enables the flag and maps the model, without injecting region/profile (customer's global Claude config owns those)", () => {
		const env = buildProviderEnv(LLM_PROVIDER.BedrockClaude, undefined, "claude-opus-4-8[1m]");
		expect(env.CLAUDE_CODE_USE_BEDROCK).toBe("1");
		expect(env.ANTHROPIC_MODEL).toBe("global.anthropic.claude-opus-4-8[1m]");
		expect(env.AWS_REGION).toBeUndefined();
		expect(env.AWS_PROFILE).toBeUndefined();
		// Only the flag, the main model and the alias-slot models are injected.
		expect(Object.keys(env).sort()).toEqual([
			"ANTHROPIC_DEFAULT_FABLE_MODEL",
			"ANTHROPIC_DEFAULT_HAIKU_MODEL",
			"ANTHROPIC_DEFAULT_OPUS_MODEL",
			"ANTHROPIC_DEFAULT_SONNET_MODEL",
			"ANTHROPIC_MODEL",
			"CLAUDE_CODE_USE_BEDROCK",
		]);
	});

	it("bedrock: a 5.6 launch maps to the verified global./us. profiles, but 5.6 never fills a slot it did not pick", () => {
		for (const geo of ["global", "us"] as const) {
			const opus = buildProviderEnv(LLM_PROVIDER.BedrockClaude, { bedrock: { geo } }, "claude-opus-5-6[1m]");
			expect(opus.ANTHROPIC_MODEL, geo).toBe(`${geo}.anthropic.claude-opus-5-6[1m]`);
			expect(opus.ANTHROPIC_DEFAULT_OPUS_MODEL, geo).toBe(opus.ANTHROPIC_MODEL);
			expect(opus.ANTHROPIC_DEFAULT_SONNET_MODEL, geo).toBe(`${geo}.anthropic.claude-sonnet-5-5`);
			const sonnet = buildProviderEnv(LLM_PROVIDER.BedrockClaude, { bedrock: { geo } }, "claude-sonnet-5-6");
			expect(sonnet.ANTHROPIC_MODEL, geo).toBe(`${geo}.anthropic.claude-sonnet-5-6`);
			expect(sonnet.ANTHROPIC_DEFAULT_OPUS_MODEL, geo).toBe(`${geo}.anthropic.claude-opus-5-5[1m]`);
		}
		for (const geo of ["global", "us", "eu", "jp"] as const) {
			const env = buildProviderEnv(LLM_PROVIDER.BedrockClaude, { bedrock: { geo } }, "claude-haiku-5-5");
			expect(env.ANTHROPIC_DEFAULT_OPUS_MODEL, geo).not.toContain("5-6");
			expect(env.ANTHROPIC_DEFAULT_SONNET_MODEL, geo).not.toContain("5-6");
		}
	});
});

