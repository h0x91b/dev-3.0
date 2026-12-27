/**
 * Bedrock models dev3 knows pi's built-in `amazon-bedrock` catalog lacks, added to an account's runtime.
 * pi's catalog is what pi-ai shipped with and the pi.dev overlay stays off (`privacy.ts`), so a model Bedrock serves
 * after that release never reaches the picker. Decision: `decisions/2026/12/21/bedrock-harness-floor-models.md`.
 */
import type { CatalogModel, CatalogRuntime } from "./chatgpt-catalog";

export const BEDROCK_PROVIDER = "amazon-bedrock";

/** Each copies a built-in sibling and overrides what differs; only ids that answered on Bedrock Runtime, or that AWS lists as active, go here. */
export const BEDROCK_FLOOR_MODELS: readonly { id: string; name: string; from: string }[] = [
	{ id: "global.openai.gpt-6.3-astra", name: "GPT-6.3 Astra (Global)", from: "global.openai.gpt-6.2-astra" },
	{ id: "global.anthropic.claude-opus-5-6", name: "Claude Opus 5.6 (Global)", from: "global.anthropic.claude-opus-5-5" },
	{ id: "global.anthropic.claude-sonnet-5-6", name: "Claude Sonnet 5.6 (Global)", from: "global.anthropic.claude-sonnet-5-5" },
	{ id: "us.anthropic.claude-opus-5-6", name: "Claude Opus 5.6 (US)", from: "us.anthropic.claude-opus-5-5" },
	{ id: "us.anthropic.claude-sonnet-5-6", name: "Claude Sonnet 5.6 (US)", from: "us.anthropic.claude-sonnet-5-5" },
];

/** pi's Bedrock list plus the floor models it lacks; null when nothing would change. */
export function bedrockProviderModels(builtin: readonly CatalogModel[]): CatalogModel[] | null {
	const byId = new Map(builtin.map((model) => [model.id, model]));
	const extra = BEDROCK_FLOOR_MODELS.filter((floor) => !byId.has(floor.id) && byId.has(floor.from)).map((floor) => ({
		...(byId.get(floor.from) as CatalogModel),
		id: floor.id,
		name: floor.name,
	}));
	return extra.length > 0 ? [...builtin, ...extra] : null;
}

export function applyBedrockFloor(runtime: Pick<CatalogRuntime, "getModels" | "registerProvider">): void {
	const models = bedrockProviderModels(runtime.getModels(BEDROCK_PROVIDER) as CatalogModel[]);
	if (models) runtime.registerProvider(BEDROCK_PROVIDER, { models: models as never[] });
}
