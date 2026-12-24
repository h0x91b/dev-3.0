import { resolveModelRate, type ModelRate } from "../shared/agent-pricing";

/** `provider:model` → rate, as saved from the pricing feed. Plain data, so a worker can price from it. */
export type PricingRates = Record<string, ModelRate>;

function canonicalNativeId(id: string): string {
	const legacyClaude = /^claude-(\d+(?:\.\d+)?)-(opus|sonnet|haiku)(?:-(?:thinking|low|medium|high|xhigh|max))*$/.exec(id);
	if (legacyClaude) return `claude-${legacyClaude[2]}-${legacyClaude[1].replaceAll(".", "-")}`;
	const claude = /^(?:claude-)?(opus|sonnet|haiku)-(\d+(?:[.-]\d+)?)(?:-(?:thinking|low|medium|high|xhigh|max))*$/.exec(id);
	if (claude) return `claude-${claude[1]}-${claude[2].replaceAll(".", "-")}`;
	return id;
}

export function bundledRate(id: string): ModelRate | null {
	if (!id.includes("/")) return resolveModelRate(canonicalNativeId(id));
	const prefix = /^(openai|anthropic|google|deepseek|z-ai|qwen|moonshotai)\//.exec(id);
	return prefix ? resolveModelRate(canonicalNativeId(id.slice(prefix[0].length))) : null;
}

/** Saved feed prices first, bundled ones where the feed has none. */
export function createPricingResolver(rates: PricingRates): (modelId: string) => ModelRate | null {
	return (modelId) => {
		const id = modelId.trim().toLowerCase().replace(/\[\d+[km]\]$/, "");
		const routedId = id.startsWith("openrouter/") ? id.slice("openrouter/".length) : id;
		const nativePrefix = !id.startsWith("openrouter/") && /^(openai|anthropic|google)\//.exec(id);
		const nativeId = canonicalNativeId(nativePrefix ? id.slice(nativePrefix[0].length) : id);
		const rate = id.includes("/")
			? rates[`openrouter:${routedId}`] ?? (nativePrefix ? rates[`${nativePrefix[1]}:${nativeId}`] : undefined)
			: rates[`openai:${id}`] ?? rates[`anthropic:${id}`] ?? rates[`google:${id}`]
				?? rates[`openai:${nativeId}`] ?? rates[`anthropic:${nativeId}`] ?? rates[`google:${nativeId}`];
		return rate ?? bundledRate(routedId);
	};
}
