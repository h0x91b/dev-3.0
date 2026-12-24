import { describe, expect, it } from "vitest";
import { DEFAULT_AGENTS, type CodingAgent, type ProviderSettings } from "../../shared/types";
import { mapModelForProvider } from "../../shared/llm-provider";
import { defaultReviewConfigId } from "../../shared/review-default";

const withClaude = (patch: Partial<CodingAgent>) => DEFAULT_AGENTS.map((a) => (a.id === "builtin-claude" ? { ...a, ...patch } : a));
const bedrock = (settings: ProviderSettings) => withClaude({ llmProvider: "bedrock", providerConfig: { bedrock: settings } });

describe("defaultReviewConfigId", () => {
	it("is Opus 5.6 on the native backend, whatever region a disabled Bedrock setup holds", () => {
		expect(defaultReviewConfigId(DEFAULT_AGENTS)).toBe("claude-auto-opus56-xhigh");
		expect(defaultReviewConfigId([])).toBe("claude-auto-opus56-xhigh");
		expect(defaultReviewConfigId(withClaude({ llmProvider: "anthropic", providerConfig: { bedrock: { geo: "eu" } } }))).toBe("claude-auto-opus56-xhigh");
	});

	it.each([
		[undefined, "claude-auto-opus5-xhigh", "global.anthropic.claude-opus-5[1m]"],
		["us", "claude-auto-opus5-xhigh", "us.anthropic.claude-opus-5[1m]"],
		["eu", "claude-auto-opus5-xhigh", "eu.anthropic.claude-opus-5[1m]"],
		["jp", "claude-auto-opus48-xhigh", "jp.anthropic.claude-opus-4-8[1m]"],
	] as const)("follows the Bedrock region %s", (geo, configId, modelId) => {
		expect(defaultReviewConfigId(bedrock({ geo }))).toBe(configId);
		const model = DEFAULT_AGENTS.flatMap((a) => a.configurations).find((c) => c.id === configId)!.model;
		expect(mapModelForProvider(model, "bedrock", geo)).toBe(modelId);
	});

	it("treats a model the user mapped to their own Bedrock id as served", () => {
		expect(defaultReviewConfigId(bedrock({ geo: "jp", modelOverrides: { "claude-opus-5[1m]": "arn:own" } }))).toBe("claude-auto-opus5-xhigh");
	});
});
