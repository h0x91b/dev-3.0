import { agentKey } from "./agent-adapters/families";
import { bedrockModelServedInGeo, getProviderDefinition, normalizeBedrockGeo } from "./llm-provider";
import { DEFAULT_REVIEW_AGENT_ID, DEFAULT_REVIEW_CONFIG_ID, LLM_PROVIDER, type CodingAgent } from "./types";

/** An unconfigured AI Review on Bedrock runs on the first of these its region serves. Opus 5 stays the default there,
 *  since AWS may refuse Opus 5.6 to an account without its data-retention terms; Japan has no Opus 5, only 4.8. */
const BEDROCK_REVIEW_CONFIG_IDS = ["claude-auto-opus5-xhigh", "claude-auto-opus48-xhigh"];

/** The preset an AI Review nobody configured runs on. A model the user mapped to their own Bedrock id counts as
 *  served. Never applied to a saved pick. */
export function defaultReviewConfigId(agents: readonly CodingAgent[]): string {
	const agent = agents.find((a) => a.id === DEFAULT_REVIEW_AGENT_ID);
	const provider = getProviderDefinition(agent?.llmProvider);
	if (!agent || provider?.id !== LLM_PROVIDER.BedrockClaude || provider.agentCommand !== agentKey(agent.baseCommand, agent.agentFamily)) return DEFAULT_REVIEW_CONFIG_ID;
	const settings = agent.providerConfig?.[provider.id];
	const served = (configId: string) => {
		const model = agent.configurations.find((c) => c.id === configId)?.model;
		if (!model) return false;
		return !!settings?.modelOverrides?.[model]?.trim() || bedrockModelServedInGeo(provider.id, model, normalizeBedrockGeo(settings?.geo));
	};
	return BEDROCK_REVIEW_CONFIG_IDS.find(served) ?? BEDROCK_REVIEW_CONFIG_IDS[0];
}
