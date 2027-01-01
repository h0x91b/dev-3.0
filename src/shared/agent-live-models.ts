/**
 * Models an agent CLI reports at runtime for the selected account (omp, pi),
 * as opposed to the curated presets in DEFAULT_AGENTS.
 *
 * A pick is stored in the ordinary `configId` as `<presetId>|model=<selector>`,
 * so tasks, panes, resume, restart and scheduled launches carry it unchanged;
 * `findAgentConfig` turns it back into the preset with that model.
 *
 * A Bedrock launch in another geography than its agent's own is stored the same
 * way, as `<presetId>|geo=<geo>`, so favorites carry it too.
 */
import { agentAwsProvider, BEDROCK_GEOS, getProviderDefinition } from "./llm-provider";
import { MODEL_RELEASE_DATES } from "./model-release-dates";
import type { AgentConfiguration, BedrockGeo, CodingAgent, LaunchVariant } from "./types";

export interface LiveModel {
	/** What the CLI's `--model` takes, e.g. `openai-codex/gpt-6.1-sol`. */
	selector: string;
	provider: string;
	id: string;
	name: string;
	/** dev3's own harness only: the efforts a reasoning model takes, listed when there is a choice. */
	thinkingLevels?: string[];
	/** dev3's own harness only: what a launch or a chat with no model picked runs. No model has it when the user must pick. */
	isDefault?: true;
}

export type AgentLiveModels = { status: "unknown" } | { status: "resolved"; models: LiveModel[] };

const LIVE_MODEL_MARKER = "|model=";

export function liveModelConfigId(presetId: string, selector: string): string {
	return `${presetId}${LIVE_MODEL_MARKER}${selector}`;
}

export function parseLiveModelConfigId(configId: string): { presetId: string; selector: string } | null {
	const at = configId.indexOf(LIVE_MODEL_MARKER);
	if (at <= 0) return null;
	const selector = configId.slice(at + LIVE_MODEL_MARKER.length);
	return selector ? { presetId: configId.slice(0, at), selector } : null;
}

const GEO_MARKER = "|geo=";

/** `configId` pinned to a Bedrock geography; null leaves the agent's own in charge. */
export function geoConfigId(configId: string, geo: BedrockGeo | null): string {
	const { baseId } = parseGeoConfigId(configId);
	return geo ? `${baseId}${GEO_MARKER}${geo}` : baseId;
}

/** A stored `configId` without its geography, and the geography it names. */
export function parseGeoConfigId(configId: string): { baseId: string; geo: BedrockGeo | null } {
	const at = configId.lastIndexOf(GEO_MARKER);
	const geo = BEDROCK_GEOS.find((known) => known === configId.slice(at + GEO_MARKER.length));
	return at > 0 && geo ? { baseId: configId.slice(0, at), geo } : { baseId: configId, geo: null };
}

/** A live selector's provider and id: the provider ends at the first "/" (a model id may contain more). */
export function liveSelectorRef(selector: string | undefined): { provider: string; id: string } | null {
	if (!selector) return null;
	const slash = selector.indexOf("/");
	return slash > 0 && slash < selector.length - 1 ? { provider: selector.slice(0, slash), id: selector.slice(slash + 1) } : null;
}

/** Presets that leave the model to the CLI — the modes a live model is offered in. */
function modelFreePresets(agent: CodingAgent): AgentConfiguration[] {
	return agent.configurations.filter((config) => !config.model && !config.modelRoles);
}

function liveConfig(preset: AgentConfiguration, selector: string, label: string): AgentConfiguration {
	return {
		...preset,
		id: liveModelConfigId(preset.id, selector),
		name: `${label} · ${preset.name}`,
		model: selector,
		groupLabel: label,
		modeLabel: preset.modeLabel ?? preset.name,
	};
}

/** The configuration a `configId` names, live-model ids included; undefined
 *  when it names nothing (callers keep their own fallback). */
export function findAgentConfig(agent: CodingAgent, configId: string | null | undefined): AgentConfiguration | undefined {
	if (!configId) return undefined;
	const exact = agent.configurations.find((config) => config.id === configId);
	if (exact) return exact;
	const { baseId, geo } = parseGeoConfigId(configId);
	if (geo) {
		const base = findAgentConfig(agent, baseId);
		// An agent that left Bedrock runs its plain preset: the region means nothing there.
		return base && (getProviderDefinition(agent.llmProvider)?.usesGeo ? { ...base, id: configId, bedrockGeo: geo } : base);
	}
	const live = parseLiveModelConfigId(configId);
	if (!live) return undefined;
	const preset = agent.configurations.find((config) => config.id === live.presetId);
	if (!preset || preset.model || preset.modelRoles) return undefined;
	return liveConfig(preset, live.selector, live.selector.split("/").pop() || live.selector);
}

/** The choice without a login when AWS pays for its agent: no picker shows that login, so nobody could approve it. */
export function withoutHiddenLogin(variant: LaunchVariant, agents: readonly CodingAgent[]): LaunchVariant {
	const agent = agents.find((a) => a.id === variant.agentId);
	if (!agent || !agentAwsProvider(agent, findAgentConfig(agent, variant.configId)?.baseCommandOverride)) return variant;
	const { accountId: _hidden, ...shown } = variant;
	return shown;
}

/** The agent with one picker group per live model, each offering every
 *  model-free preset as its modes. Order of `models` is kept. */
export function withLiveModelConfigs(agent: CodingAgent, models: readonly LiveModel[]): CodingAgent {
	const presets = modelFreePresets(agent);
	if (presets.length === 0 || models.length === 0) return agent;
	const nameCount = new Map<string, number>();
	for (const model of models) nameCount.set(model.name, (nameCount.get(model.name) ?? 0) + 1);
	const label = (model: LiveModel) => ((nameCount.get(model.name) ?? 0) > 1 ? `${model.name} · ${model.provider}` : model.name);
	const live = models.flatMap((model) => presets.map((preset) => liveConfig(preset, model.selector, label(model))));
	return { ...agent, configurations: [...agent.configurations, ...live] };
}

/** The agent with the live-model config `configId` names, when it is one the
 *  list does not hold (still loading, or another account's model), so the
 *  picker can still show what is selected. */
export function withSelectedLiveConfig(agent: CodingAgent, configId: string | null | undefined): CodingAgent {
	if (!configId || agent.configurations.some((config) => config.id === configId)) return agent;
	const config = parseLiveModelConfigId(configId) ? findAgentConfig(agent, configId) : undefined;
	return config ? { ...agent, configurations: [...agent.configurations, config] } : agent;
}

export function isLiveModelConfig(config: AgentConfiguration): boolean {
	return parseLiveModelConfigId(config.id) !== null;
}

function versionParts(id: string): number[] {
	const match = id.match(/\d+(?:[.-]\d+)*/);
	return match ? match[0].split(/[.-]/).map(Number) : [];
}

function compareVersionsDesc(a: number[], b: number[]): number {
	for (let i = 0; i < Math.max(a.length, b.length); i++) {
		const diff = (b[i] ?? -1) - (a[i] ?? -1);
		if (diff !== 0) return diff;
	}
	return 0;
}

const DIRECT_CLAUDE_PROVIDER = "anthropic";
/** The only models a direct Claude sign-in may default to, best first. Any other, Fable included, is the user's pick. */
export const DIRECT_CLAUDE_DEFAULTS: readonly string[] = ["claude-opus-5-6", "claude-opus-5-5"];
/** Claude models, direct or on Bedrock, newer than the GPT an account may default to: offered, but no reason to move its default. */
const NOT_NEWEST: ReadonlySet<string> = new Set(["claude-opus-5-6", "claude-sonnet-5-6"]);

/** `unlisted`: the account's own API answered with a model list that lacks it (`anthropic-catalog.ts`). */
type Dev3Model = LiveModel & { unlisted?: true };

/**
 * What a dev3 account runs when nobody picked a model: its own startup model, else the newest one. Where that newest is a
 * direct Claude model it is Opus 5.6, else Opus 5.5, else null: the user picks, and dev3 never moves to another model or
 * provider (`decisions/2026/12/22/dev3-agent-opus-only-claude-default.md`). The 5.6 models are left out of "newest", so an
 * account that also holds a ChatGPT or Bedrock sign-in keeps the default it had.
 */
export function dev3DefaultModel<T extends Dev3Model>(models: readonly T[], startup: { provider: string; id: string } | null): T | null {
	const own = startup ? models.find((model) => model.provider === startup.provider && model.id === startup.id) : undefined;
	if (own) return own;
	const direct = (id: string) => models.find((model) => model.provider === DIRECT_CLAUDE_PROVIDER && model.id === id);
	const settled = models.filter((model) => (model.provider !== DIRECT_CLAUDE_PROVIDER && model.provider !== BEDROCK_PROVIDER) || !NOT_NEWEST.has(bedrockParts(model).base));
	const newest = (sortLiveModelsNewestFirst(settled.length > 0 ? settled : models) as T[])[0];
	if (!newest || newest.provider !== DIRECT_CLAUDE_PROVIDER) return newest ?? null;
	return DIRECT_CLAUDE_DEFAULTS.map(direct).find((model) => model && !model.unlisted) ?? null;
}

/** The order a dev3 account's models are offered in: its default (`dev3DefaultModel`) first, then newest first. */
export function dev3ModelOrder<T extends Dev3Model>(models: readonly T[], startup: { provider: string; id: string } | null): T[] {
	const lead = dev3DefaultModel(models, startup);
	const rest = sortLiveModelsNewestFirst(models.filter((model) => model !== lead)) as T[];
	return lead ? [lead, ...rest] : rest;
}

/** Newest first. Models group into families by their id up to the first digit
 *  (`gpt-`, `claude-opus-`); families order by the newest release date dev3
 *  knows for any member (a `[1m]`-keyed date also dates the plain id), models
 *  inside one by version number. A model dev3 has never heard of still lands
 *  on top of its family instead of at the bottom. */
export function sortLiveModelsNewestFirst(models: readonly LiveModel[]): LiveModel[] {
	const familyOf = (model: LiveModel) => bedrockParts(model).base.replace(/\d.*$/, "");
	const familyDate = new Map<string, string>();
	for (const model of models) {
		const base = bedrockParts(model).base;
		const date = MODEL_RELEASE_DATES[base] ?? MODEL_RELEASE_DATES[`${base}[1m]`] ?? "";
		const family = familyOf(model);
		if (date > (familyDate.get(family) ?? "")) familyDate.set(family, date);
	}
	return [...models].sort((a, b) => {
		const byFamily = (familyDate.get(familyOf(b)) ?? "").localeCompare(familyDate.get(familyOf(a)) ?? "");
		if (byFamily !== 0) return byFamily;
		if (familyOf(a) !== familyOf(b)) return familyOf(a).localeCompare(familyOf(b));
		const byVersion = compareVersionsDesc(versionParts(bedrockParts(a).base), versionParts(bedrockParts(b).base));
		if (byVersion !== 0) return byVersion;
		const byGeo = bedrockGeoRank(bedrockParts(a).geo) - bedrockGeoRank(bedrockParts(b).geo);
		return byGeo !== 0 ? byGeo : a.name.localeCompare(b.name);
	});
}

const BEDROCK_PROVIDER = "amazon-bedrock";

/** A Bedrock id as `[<geo>.]<vendor>.<model>`: `global.anthropic.claude-opus-5-5` is `claude-opus-5-5` in `global`. */
function bedrockParts(model: LiveModel): { base: string; geo: string | null } {
	if (model.provider !== BEDROCK_PROVIDER) return { base: model.id, geo: null };
	const match = model.id.match(/^(?:([a-z]+)\.(?=[a-z][a-z-]*\.))?[a-z][a-z-]*\.(.+)$/);
	return match ? { base: match[2], geo: match[1] ?? null } : { base: model.id, geo: null };
}

/** A Bedrock model apart from its region: one `base` in every region it is listed for. Null for another provider's model. */
export function bedrockModelRegion(model: { provider: string; id: string }): { base: string; geo: string | null } | null {
	return model.provider === BEDROCK_PROVIDER ? bedrockParts({ ...model, name: model.id, selector: model.id }) : null;
}

/** Whether both are one Bedrock model, in whatever regions. */
export function sameBedrockModel(a: { provider: string; id: string }, b: { provider: string; id: string }): boolean {
	const base = bedrockModelRegion(a)?.base;
	return base !== undefined && base === bedrockModelRegion(b)?.base;
}

/** pi names a Bedrock model with its region at the end, and two of them as "AU Anthropic Claude …". */
export const withoutRegionName = (name: string): string => name.replace(/ \((?:Global|US|EU|JP|AU|CA|Canada|India|APAC)\)$/, "").replace(/^AU Anthropic /, "");

/** A Claude id without its release date and Bedrock version: `claude-haiku-4-5-20251001-v1:0` is `claude-haiku-4-5`. */
export function undated(id: string): string {
	return id.replace(/-v\d+(:\d+)?$/, "").replace(/-\d{8}$/, "");
}

/** How a Bedrock account lists a model another provider serves, by dev3's geo order; null when it lacks it. */
export function bedrockTwin<T extends { provider: string; id: string }>(model: { id: string }, listed: readonly T[]): T | null {
	const parts = (option: T) => bedrockParts({ ...option, name: option.id, selector: option.id });
	const twins = listed.filter((option) => option.provider === BEDROCK_PROVIDER && undated(parts(option).base) === undated(model.id));
	return twins.sort((a, b) => bedrockGeoRank(parts(a).geo) - bedrockGeoRank(parts(b).geo))[0] ?? null;
}

/**
 * dev3's geo order first (`global` leads), then any other geo, then the bare foundation-model id: current Claude
 * models refuse on-demand calls without an inference profile, and an SCP may allow only one geo.
 */
export function bedrockGeoRank(geo: string | null): number {
	if (geo === null) return BEDROCK_GEOS.length + 1;
	const at = (BEDROCK_GEOS as readonly string[]).indexOf(geo);
	return at >= 0 ? at : BEDROCK_GEOS.length;
}
