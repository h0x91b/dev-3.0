import { isUneditedPreset } from "./shipped-preset";
import { DEFAULT_AGENTS, type AgentConfiguration, type CodingAgent } from "./types/coding-agents";
import { LLM_PROVIDER } from "./types/model-routing";

/**
 * Models older than the latest two generations of their line, per built-in agent. Their presets stay in
 * DEFAULT_AGENTS, so old tasks, favorites and settings keep their model, price and permissions; they are only left
 * out of new choices. See decisions/2026/12/23/hide-superseded-model-presets.md.
 */
export const SUPERSEDED_MODELS: Readonly<Record<string, ReadonlySet<string>>> = {
	"builtin-claude": new Set([
		"claude-opus-5[1m]",
		"claude-opus-4-8[1m]",
		"claude-opus-4-7[1m]",
		"claude-sonnet-5",
		"claude-fable-5",
	]),
	"builtin-codex": new Set([
		"gpt-6-astra",
		"gpt-6-sol",
		"gpt-5.6-sol",
		// Second newest Terra, but OpenAI retired it in Codex in favour of 6.1.
		"gpt-5.6-terra",
		"gpt-5.5",
	]),
};

export interface OfferOptions {
	/** Presets to list anyway: the current selection, favorites. The agent's own default is always listed. */
	keepConfigIds?: readonly (string | null | undefined)[];
	/** The proxy's only presets run on a superseded model; turning it on in Settings is what asks for them. */
	pxpipeProxyEnabled?: boolean;
}

const shippedPresets = new Map(DEFAULT_AGENTS.map((agent) => [agent.id, new Map(agent.configurations.map((c) => [c.id, c]))]));

/** True for a built-in preset that ships on a superseded model. A user's own preset, or one they edited in any
 *  way, never is; nor is any on a third-party backend, whose regions may not serve the newer models. */
export function isSupersededPreset(agent: CodingAgent, config: AgentConfiguration): boolean {
	if (agent.llmProvider && agent.llmProvider !== LLM_PROVIDER.Native) return false;
	if (!config.model || !SUPERSEDED_MODELS[agent.id]?.has(config.model)) return false;
	const shipped = shippedPresets.get(agent.id)?.get(config.id);
	return !!shipped && isUneditedPreset(config, shipped);
}

/** The agent's presets to list for a new choice, in stored order. */
export function offeredConfigurations(agent: CodingAgent, options: OfferOptions = {}): AgentConfiguration[] {
	return agent.configurations.filter(
		(config) =>
			!isSupersededPreset(agent, config) ||
			config.id === agent.defaultConfigId ||
			options.keepConfigIds?.includes(config.id) ||
			(config.requiresPxpipeProxy === true && options.pxpipeProxyEnabled === true),
	);
}
