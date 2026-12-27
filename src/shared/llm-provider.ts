/**
 * LLM provider (backend) registry for agents with selectable backends.
 *
 * dev3's built-in configs select a model with `--model` using each agent's
 * native aliases (e.g. `claude-opus-4-8[1m]`, `gpt-5.6-sol`). Third-party
 * backends like Amazon Bedrock reject those — they need provider-native model
 * ids. When an agent is set to a third-party provider, dev3 pins the mapped
 * model id via the delivery channel the agent supports:
 *   - env (`modelEnv`, e.g. Claude's ANTHROPIC_MODEL): the enable flag + model
 *     are injected as env vars and the `--model` flag is omitted (agents.ts).
 *   - flag (no `modelEnv`, e.g. Codex): the `--model` value is rewritten to the
 *     mapped id and `enableArgs` (e.g. `-c model_provider="amazon-bedrock"`)
 *     are appended to the launch command.
 *
 * dev3 does NOT manage credentials or GCP project — the customer configures
 * those in their own global agent setup (shell env, ~/.claude/settings.json,
 * ~/.codex/config.toml). The one exception is the optional per-launch AWS
 * profile pick (`resolveBedrockProfile`), which only names a profile.
 *
 * The model id is DERIVED from the config's alias by each provider's
 * `mapFamily` — there is no per-model table to maintain, so adding a model to
 * DEFAULT_AGENTS needs no change here, for any agent or provider. dev3 ALWAYS
 * pins the model (never lets the agent pick its own default — that would let
 * the control plane and data plane diverge). The user can override the id per
 * model in settings for region-specific inference-profile prefixes or ARNs.
 *
 * Adding a provider: append a `ProviderDefinition` to PROVIDER_REGISTRY (plus
 * its id in `LLM_PROVIDER` and i18n labels). No call site needs to special-case
 * it — the registry drives env/args injection, the settings UI, and the model
 * table. Adding a backend for a NEW agent: same, with `agentCommand` set to
 * that agent and a `NATIVE_PROVIDER_LABEL` entry for its default backend.
 *
 * This module is pure (no I/O) so it is fully unit-testable.
 */

import { agentKey } from "./agent-adapters/families";
import { CLAUDE_MODEL_SLOTS, claudeModelFamily, type ClaudeModelSlot } from "./agent-accounts";
import { MODEL_RELEASE_DATES } from "./model-release-dates";
import { DEFAULT_AGENTS, LLM_PROVIDER, type AgentFamily, type BedrockGeo, type BedrockProfile, type LlmProvider, type ProviderConfig } from "./types";

/** Strip dev3's `[1m]` 1M-context marker and any `@`-dated snapshot suffix to
 *  get the canonical Anthropic model family key (e.g. `claude-opus-4-8`). */
export function normalizeAlias(model: string): string {
	return model
		.trim()
		.replace(/\[1m\]$/i, "")
		.replace(/@.*$/, "")
		.trim();
}

/** Whether the model alias carried dev3's `[1m]` 1M-context marker. */
export function wantsLongContext(model: string): boolean {
	return /\[1m\]$/i.test(model.trim());
}

/** Non-family aliases dev3 uses in its configs → canonical Anthropic family key. */
const ALIAS_FAMILY: Record<string, string> = {
	sonnet: "claude-sonnet-4-6",
	opus: "claude-opus-5",
	haiku: "claude-haiku-4-5",
	"anthropic/claude-opus-4-6": "claude-opus-4-6",
	"anthropic/claude-sonnet-4-6": "claude-sonnet-4-6",
	"anthropic/claude-haiku-4-5": "claude-haiku-4-5",
};

/** Resolve a model alias to its canonical Anthropic family key. */
function resolveFamily(model: string): string {
	const normalized = normalizeAlias(model);
	return ALIAS_FAMILY[normalized] ?? ALIAS_FAMILY[model.trim()] ?? normalized;
}

/** Default cross-region inference-profile prefix when the user hasn't chosen one. */
export const DEFAULT_BEDROCK_GEO: BedrockGeo = "global";

/** The selectable Bedrock geo prefixes, for the settings toggle. `apac` was
 *  dropped on 2026-09-09: no current-generation model has an `apac.` profile,
 *  Bedrock serves that geography as `jp.` (only the 4.x generation, see
 *  `BEDROCK_GEO_GAPS`). */
export const BEDROCK_GEOS: BedrockGeo[] = ["global", "us", "eu", "jp", "au", "ca"];

/** A stored geo dev3 no longer offers (`apac`, saved before it was dropped)
 *  reads as the default — the settings file is rewritten in place, never moved. */
export function normalizeBedrockGeo(geo: BedrockGeo | undefined): BedrockGeo {
	return geo && (BEDROCK_GEOS as string[]).includes(geo) ? geo : DEFAULT_BEDROCK_GEO;
}

/** Families whose Bedrock id is not the bare family key. Everything else is
 *  `<geo>.anthropic.<family>` verbatim (verified live 2026-09-09). */
const BEDROCK_ANTHROPIC_IDS: Record<string, string> = {
	"claude-haiku-4-5": "claude-haiku-4-5-20251001-v1:0",
	"claude-opus-4-6": "claude-opus-4-6-v1",
};

const FABLE = ["claude-fable-5", "claude-fable-5-1", "claude-fable-5-2"];
/** `global.` and `us.` only (Claude Code 2.1.354 changelog and Bedrock docs, read 2026-12-21). */
const CLAUDE_5_6 = ["claude-opus-5-6", "claude-sonnet-5-6"];
/**
 * Families a geo does NOT serve, per provider, or with `only` the ones it does. Advisory: it marks a row and never
 * blocks a launch, but it also keeps a family out of the alias-slot pinning below. A family absent from the table counts
 * as served. `bedrock-geo-table.test.ts` holds it to the model list dev3 Agent ships.
 */
const BEDROCK_GEO_GAPS: Partial<Record<LlmProvider, Partial<Record<BedrockGeo, string[] | "all" | { only: string[] }>>>> = {
	[LLM_PROVIDER.BedrockClaude]: {
		eu: [...FABLE, ...CLAUDE_5_6],
		jp: [...FABLE, ...CLAUDE_5_6, "claude-opus-4-6", "claude-opus-5", "claude-sonnet-5", "claude-sonnet-5-5"],
		au: [...FABLE, ...CLAUDE_5_6],
		ca: { only: ["claude-haiku-5-5", "claude-sonnet-5-5"] },
	},
	[LLM_PROVIDER.BedrockCodex]: { eu: "all", jp: "all", au: "all", ca: "all" },
};

/** Whether the derived id for this alias is known to exist in the geo.
 *  True whenever dev3 has no data saying otherwise. */
export function bedrockModelServedInGeo(provider: LlmProvider | undefined, model: string, geo: BedrockGeo): boolean {
	const gaps = provider ? BEDROCK_GEO_GAPS[provider]?.[geo] : undefined;
	if (!gaps || gaps === "all") return !gaps;
	const family = resolveFamily(model);
	return Array.isArray(gaps) ? !gaps.includes(family) : gaps.only.includes(family);
}

/**
 * Static description of a third-party LLM backend. Everything dev3 needs to
 * inject env, render the settings panel, and map models lives here — call sites
 * read the registry instead of branching on the provider id.
 */
export interface ProviderDefinition {
	/** Canonical provider id (matches an `LLM_PROVIDER` value). */
	id: LlmProvider;
	/**
	 * The agent this backend belongs to, identified by its base command's last
	 * segment (e.g. `"claude"`). The provider toggle only appears on agents whose
	 * `baseCommand` resolves to this, and only that agent's launches use it.
	 */
	agentCommand: string;
	/** i18n key for the human-readable provider name (the toggle button label). */
	labelKey: string;
	/** i18n key for the help text shown under the provider's settings. */
	hintKey: string;
	/** Env var dev3 sets to `"1"` to route the agent at this backend. */
	enableEnv?: string;
	/**
	 * Env var that receives the pinned provider model id (e.g. ANTHROPIC_MODEL).
	 * When set, the `--model` flag is omitted and the model is delivered via env;
	 * when absent, the `--model` value is rewritten to the mapped id instead.
	 */
	modelEnv?: string;
	/** Also pin Claude Code's own aliases (`/model haiku`, a subagent's `model: sonnet`)
	 *  through `ANTHROPIC_DEFAULT_<SLOT>_MODEL`. Unpinned, they fall back to built-in
	 *  ids the backend may not serve or allow. */
	pinsAliasSlots?: boolean;
	/** Raw (unescaped) CLI args appended to launches to route the agent at this
	 *  backend (e.g. Codex's `-c model_provider="amazon-bedrock"`). */
	enableArgs?: string[];
	/** Whether this provider exposes the Bedrock-style geo (inference-profile) selector. */
	usesGeo: boolean;
	/** Whether launches can pick a named AWS profile (`ProviderSettings.profiles`). */
	usesAwsProfiles?: boolean;
	/**
	 * Map a canonical model family key to this provider's native model id.
	 * `geo` is supplied for geo-aware providers; ignore it otherwise.
	 */
	mapFamily(family: string, geo: BedrockGeo): string;
}

/**
 * The third-party providers dev3 supports, keyed by id. The default Anthropic
 * API is intentionally absent — it injects nothing and uses `--model` as usual.
 */
export const PROVIDER_REGISTRY: Partial<Record<LlmProvider, ProviderDefinition>> = {
	[LLM_PROVIDER.BedrockClaude]: {
		id: LLM_PROVIDER.BedrockClaude,
		agentCommand: "claude",
		labelKey: "settings.providerBedrock",
		hintKey: "settings.providerBedrockHint",
		enableEnv: "CLAUDE_CODE_USE_BEDROCK",
		modelEnv: "ANTHROPIC_MODEL",
		pinsAliasSlots: true,
		usesGeo: true,
		usesAwsProfiles: true,
		// `<geo>.anthropic.<family>` inference profiles, derived from the alias —
		// a new model needs no registry edit unless Bedrock dates its id.
		mapFamily: (family, geo) => `${geo}.anthropic.${BEDROCK_ANTHROPIC_IDS[family] ?? family}`,
	},
	[LLM_PROVIDER.BedrockCodex]: {
		id: LLM_PROVIDER.BedrockCodex,
		agentCommand: "codex",
		labelKey: "settings.providerBedrock",
		hintKey: "settings.providerBedrockCodexHint",
		// Codex has no model env var: the model rides the --model flag (rewritten
		// to the mapped id) and the backend is selected via a config override.
		// Caveat: a config with NO model emits no --model, so codex falls back to
		// its own default (all built-in codex configs set one; custom configs may not).
		// The Bedrock Runtime provider, not codex's OpenAI-compatible
		// `amazon-bedrock` (Mantle) one: Mantle does not serve gpt-6-astra at all
		// (decisions/2026/09/09/codex-bedrock-runtime-provider-geo-prefix.md).
		enableArgs: ["-c", 'model_provider="amazon-bedrock-runtime"'],
		usesGeo: true,
		usesAwsProfiles: true,
		// Runtime rejects the bare `openai.<family>` id; it wants the
		// `<geo>.openai.<family>` inference profile, same shape as Anthropic's.
		mapFamily: (family, geo) => `${geo}.openai.${family}`,
	},
};

/**
 * The "native" (default) backend each agent-with-backends falls back to when no
 * third-party provider is selected. Keyed by the agent's base-command segment;
 * the value is the i18n label key for the toggle's first button. The native
 * option injects nothing and uses `--model` as usual (provider id `anthropic`,
 * the LlmProvider default).
 */
const NATIVE_PROVIDER_LABEL: Record<string, string> = {
	claude: "settings.providerAnthropic",
	codex: "settings.providerOpenAI",
};

/** The third-party provider definitions registered for a given agent. */
export function thirdPartyProvidersForAgent(baseCommand: string, family?: AgentFamily): ProviderDefinition[] {
	const key = agentKey(baseCommand, family);
	return Object.values(PROVIDER_REGISTRY)
		.filter((def): def is ProviderDefinition => def != null && def.agentCommand === key);
}

/**
 * The selectable provider options for an agent: the native (default) backend
 * first, then every registered third-party backend. Empty when the agent has no
 * registered backend — its launches always use the native API and no toggle is
 * shown. The native option's `id` is the `anthropic` default sentinel.
 */
export function providersForAgent(
	baseCommand: string,
	family?: AgentFamily,
): { id: LlmProvider; labelKey: string }[] {
	const third = thirdPartyProvidersForAgent(baseCommand, family);
	if (third.length === 0) return [];
	const nativeLabel = NATIVE_PROVIDER_LABEL[agentKey(baseCommand, family)] ?? "settings.providerNative";
	return [
		{ id: LLM_PROVIDER.Native, labelKey: nativeLabel },
		...third.map((def) => ({ id: def.id, labelKey: def.labelKey })),
	];
}

/** Look up the registry entry for a provider id (undefined for the native default / unknown). */
export function getProviderDefinition(provider: LlmProvider | undefined): ProviderDefinition | undefined {
	return provider ? PROVIDER_REGISTRY[provider] : undefined;
}

/** True when the provider delivers the model via env (`modelEnv`), so the
 *  `--model` flag must be omitted from the launch command. */
export function providerOmitsModelFlag(provider: LlmProvider | undefined): boolean {
	return getProviderDefinition(provider)?.modelEnv != null;
}

/**
 * The provider-native model id to pin for a launch: a per-model manual override
 * wins, else the id is mapped/derived from the launching config's alias (with
 * the selected geo where the provider uses one). Undefined for the native
 * default or when the config has no model.
 */
export function providerPinnedModel(
	provider: LlmProvider | undefined,
	providerConfig: ProviderConfig | undefined,
	configModel: string | undefined,
): string | undefined {
	const def = getProviderDefinition(provider);
	if (!def) return undefined;
	const settings = providerConfig?.[def.id];
	const geo = normalizeBedrockGeo(settings?.geo);
	return (
		resolveModelOverride(settings?.modelOverrides, configModel) ||
		mapModelForProvider(configModel, def.id, geo)
	);
}

/**
 * Resolve the provider-native model id for a dev3 config model alias.
 *
 * dev3 always pins the model on a third-party backend rather than letting the
 * agent fall back to its own default — otherwise the control plane (dev3) and
 * the data plane (the launched agent) could run different models. The id is
 * derived from the normalized alias via the provider's `mapFamily`. Returns
 * undefined for the native default or when no model is given.
 */
export function mapModelForProvider(
	model: string | undefined,
	provider: LlmProvider | undefined,
	geo: BedrockGeo = DEFAULT_BEDROCK_GEO,
): string | undefined {
	const def = getProviderDefinition(provider);
	if (!def || !model || !model.trim()) return undefined;
	const id = def.mapFamily(resolveFamily(model), geo);
	// Preserve dev3's 1M-context marker where the provider understands it.
	return wantsLongContext(model) ? `${id}[1m]` : id;
}

/**
 * Build the environment variables to inject for a launch under the selected
 * provider. Returns an empty object for the native default (nothing to inject,
 * `--model` is passed as usual) and for providers that route entirely via CLI
 * args (`enableArgs`, no `enableEnv`/`modelEnv` — e.g. Codex on Bedrock).
 *
 * `configModel` is the model alias of the config being launched, used to derive
 * the provider model id when the user hasn't set an explicit override.
 */
export function buildProviderEnv(
	provider: LlmProvider | undefined,
	providerConfig: ProviderConfig | undefined,
	configModel: string | undefined,
): Record<string, string> {
	const def = getProviderDefinition(provider);
	if (!def) return {};

	const env: Record<string, string> = {};

	// dev3 injects only the provider flag + the pinned models. Region, AWS profile,
	// and GCP project come from the customer's own global agent config — dev3
	// does not manage credentials.
	if (def.enableEnv) env[def.enableEnv] = "1";
	// Always pin the model: only a config with no model leaves it unset.
	if (def.modelEnv) {
		const model = providerPinnedModel(provider, providerConfig, configModel);
		if (model) env[def.modelEnv] = model;
	}
	if (def.pinsAliasSlots) Object.assign(env, aliasSlotEnv(def.id, providerConfig, configModel));
	return env;
}

/** A preset that sets ANTHROPIC_MODEL itself also owns its launch slot: the slot var
 *  outranks ANTHROPIC_MODEL for the `--model` rewrite, so a derived one would hide it. */
export function presetModelSlotEnv(
	provider: LlmProvider | undefined,
	configModel: string | undefined,
	presetEnv: Record<string, string> | undefined,
): Record<string, string> {
	const model = presetEnv?.ANTHROPIC_MODEL;
	const slot = configModel ? claudeModelFamily(configModel) : null;
	if (!getProviderDefinition(provider)?.pinsAliasSlots || !model || !slot) return {};
	const key = `ANTHROPIC_DEFAULT_${slot.toUpperCase()}_MODEL`;
	return key in presetEnv ? {} : { [key]: model };
}

/** Families never pinned into a slot the launch did not pick. Opus 5.6 needs Bedrock data
 *  retention (a refused request otherwise) and a pin defeats Claude Code's own fallback to
 *  5.5, so `/model opus` or a `model: sonnet` subagent stays on 5.5 until chosen outright. */
const SLOT_PIN_HOLDBACK = new Set(["claude-opus-5-6", "claude-sonnet-5-6"]);

/** The newest built-in Claude preset model per alias slot that the geo serves,
 *  ranked by `MODEL_RELEASE_DATES`; DEFAULT_AGENTS order breaks a tie. */
function newestClaudeModelPerSlot(provider: LlmProvider, geo: BedrockGeo): Partial<Record<ClaudeModelSlot, string>> {
	const claude = DEFAULT_AGENTS.find((a) => a.id === "builtin-claude");
	const newest: Partial<Record<ClaudeModelSlot, string>> = {};
	for (const { model } of claude?.configurations ?? []) {
		const slot = model ? claudeModelFamily(model) : null;
		if (!model || !slot || SLOT_PIN_HOLDBACK.has(resolveFamily(model)) || !bedrockModelServedInGeo(provider, model, geo)) continue;
		const current = newest[slot];
		if (!current || (MODEL_RELEASE_DATES[model] ?? "") > (MODEL_RELEASE_DATES[current] ?? "")) newest[slot] = model;
	}
	return newest;
}

/** `ANTHROPIC_DEFAULT_<SLOT>_MODEL` for every alias slot: the launching model for its
 *  own slot, the newest built-in model for the rest, mapped like the main model. */
function aliasSlotEnv(
	provider: LlmProvider,
	providerConfig: ProviderConfig | undefined,
	configModel: string | undefined,
): Record<string, string> {
	const geo = normalizeBedrockGeo(providerConfig?.[provider]?.geo);
	const newest = newestClaudeModelPerSlot(provider, geo);
	const launchSlot = configModel ? claudeModelFamily(configModel) : null;
	const env: Record<string, string> = {};
	for (const slot of CLAUDE_MODEL_SLOTS) {
		// A slot the geo serves no model for stands in with the launching model.
		const model = slot === launchSlot ? configModel : (newest[slot] ?? configModel);
		const id = providerPinnedModel(provider, providerConfig, model);
		if (id) env[`ANTHROPIC_DEFAULT_${slot.toUpperCase()}_MODEL`] = id;
	}
	return env;
}

/** Look up a per-model manual override (keyed by the dev3 config model alias),
 *  trimming whitespace. Returns undefined when there's no non-empty override. */
function resolveModelOverride(
	overrides: Record<string, string> | undefined,
	configModel: string | undefined,
): string | undefined {
	if (!overrides || !configModel) return undefined;
	const value = overrides[configModel];
	return value?.trim() || undefined;
}

/**
 * The distinct Claude model aliases dev3 ships in its built-in configs, with the
 * default provider id each maps to. Drives the settings override table. The list
 * is derived from DEFAULT_AGENTS at call time so it never drifts from the configs.
 */
export function defaultModelMap(
	models: string[],
	provider: LlmProvider,
	geo: BedrockGeo = DEFAULT_BEDROCK_GEO,
): { model: string; defaultId: string }[] {
	const seen = new Set<string>();
	const rows: { model: string; defaultId: string }[] = [];
	for (const model of models) {
		if (!model || seen.has(model)) continue;
		seen.add(model);
		const defaultId = mapModelForProvider(model, provider, geo);
		if (defaultId) rows.push({ model, defaultId });
	}
	return rows;
}

/** The AWS profiles a launch of this provider can pick from; empty when the
 *  provider does not take one or none are configured. */
export function bedrockProfilesFor(
	provider: LlmProvider | undefined,
	providerConfig: ProviderConfig | undefined,
): BedrockProfile[] {
	const def = getProviderDefinition(provider);
	if (!def?.usesAwsProfiles) return [];
	// The name is the pick's identity, so only the first entry per name is offered:
	// a second one would show in the picker yet resolve to the first.
	const seen = new Set<string>();
	return (providerConfig?.[def.id]?.profiles ?? []).filter((p) => {
		if (!p.name.trim() || !p.awsProfile.trim() || seen.has(p.name)) return false;
		seen.add(p.name);
		return true;
	});
}

/**
 * Resolve a launch's AWS profile pick. `undefined` → the provider's
 * `defaultProfile`; `null` → none (the project env decides); a name → that
 * entry. A name no longer in the list resolves to none, flagged `missing`.
 */
export function resolveBedrockProfile(
	provider: LlmProvider | undefined,
	providerConfig: ProviderConfig | undefined,
	selection: string | null | undefined,
): { profile: BedrockProfile | null; missing?: string } {
	const profiles = bedrockProfilesFor(provider, providerConfig);
	const def = getProviderDefinition(provider);
	if (selection === null || !def?.usesAwsProfiles) return { profile: null };
	// An agent without profiles still has to say that it cannot follow a name it was given.
	if (profiles.length === 0) return selection ? { profile: null, missing: selection } : { profile: null };
	const name = selection ?? providerConfig?.[def.id]?.defaultProfile;
	if (!name) return { profile: null };
	const profile = profiles.find((p) => p.name === name) ?? null;
	return profile ? { profile } : { profile: null, missing: name };
}

/** The env a picked AWS profile injects. AWS_REGION only when the entry sets one. */
export function bedrockProfileEnv(profile: BedrockProfile | null): Record<string, string> {
	if (!profile) return {};
	const env: Record<string, string> = { AWS_PROFILE: profile.awsProfile.trim() };
	const region = profile.region?.trim();
	if (region) env.AWS_REGION = region;
	return { ...env, ...profile.awsFiles };
}

/** The Bedrock backend an agent record runs its command on, whose bill is the AWS account's: its Claude or Codex login pays nothing. */
export function agentAwsProvider(
	agent: { baseCommand: string; agentFamily?: AgentFamily; llmProvider?: LlmProvider } | undefined,
	baseCommandOverride?: string,
): LlmProvider | undefined {
	const def = getProviderDefinition(agent?.llmProvider);
	return agent && def?.usesAwsProfiles && def.agentCommand === agentKey(baseCommandOverride || agent.baseCommand, agent.agentFamily) ? def.id : undefined;
}

/** AWS regions offered as a pick-list. Suggestions only: any other region can be typed. */
export const AWS_REGION_SUGGESTIONS = [
	"us-east-1", "us-east-2", "us-west-2", "ca-central-1",
	"eu-central-1", "eu-north-1", "eu-west-1", "eu-west-2", "eu-west-3",
	"ap-northeast-1", "ap-northeast-3", "ap-south-1", "ap-southeast-1", "ap-southeast-2",
];

/** Whether AWS takes a `<geo>.` model id from this AWS region: every profile but `global.` is called from inside its
 *  own geography, `global.` from anywhere. An unknown region counts as fine. */
export function awsRegionFitsGeo(region: string | undefined, geo: BedrockGeo): boolean {
	const own: Partial<Record<BedrockGeo, RegExp>> = { us: /^(us-(east|west)|ca)-/, eu: /^eu-/, jp: /^ap-northeast-[13]$/, au: /^ap-southeast-[24]$/, ca: /^ca-/ };
	return !region?.trim() || (own[geo]?.test(region.trim()) ?? true);
}

/** The agent with this launch's geography in place of its own; unchanged when the launch names none. */
export function withBedrockGeo<A extends { llmProvider?: LlmProvider; providerConfig?: ProviderConfig }>(agent: A, geo: BedrockGeo | null | undefined): A {
	const provider = agent.llmProvider;
	if (!geo || !provider || !getProviderDefinition(provider)?.usesGeo) return agent;
	return { ...agent, providerConfig: { ...agent.providerConfig, [provider]: { ...agent.providerConfig?.[provider], geo } } };
}

/** The AWS profiles an agent record offers, honouring the same "provider must
 *  belong to this agent's command" guard the launcher applies. */
export function agentBedrockProfiles(
	agent: { baseCommand: string; agentFamily?: AgentFamily; llmProvider?: LlmProvider; providerConfig?: ProviderConfig } | undefined,
	baseCommandOverride?: string,
): BedrockProfile[] {
	const provider = agentAwsProvider(agent, baseCommandOverride);
	return provider ? bedrockProfilesFor(provider, agent?.providerConfig) : [];
}

/** `name`, or the same with a number when another entry has it. */
export function freeProfileName(profiles: readonly BedrockProfile[], name: string): string {
	const taken = new Set(profiles.map((entry) => entry.name.trim()));
	let free = name;
	for (let n = 2; taken.has(free); n++) free = `${name} (${n})`;
	return free;
}

/** Whether an agent's entry stands for this profile: another file's profile of that name is another account. A region the
 *  entry sets is kept for a profile that names none, but an entry without one would lose the profile's. */
export function sameAwsProfile(entry: Omit<BedrockProfile, "name">, wanted: Omit<BedrockProfile, "name">): boolean {
	const region = wanted.region?.trim();
	return entry.awsProfile.trim() === wanted.awsProfile.trim() && (!region || entry.region?.trim() === region) && entry.awsFiles?.AWS_CONFIG_FILE === wanted.awsFiles?.AWS_CONFIG_FILE && entry.awsFiles?.AWS_SHARED_CREDENTIALS_FILE === wanted.awsFiles?.AWS_SHARED_CREDENTIALS_FILE;
}

/** `profiles` with a profile from the AWS files offered too, and the name to pick it by. One already listed is kept, and no listed name moves to another account. */
export function withAwsProfile(profiles: BedrockProfile[], found: BedrockProfile): { profiles: BedrockProfile[]; name: string } {
	// Of entries sharing a name only the first can be picked: a later one would run on the first one's account.
	const seen = new Set<string>();
	const listed = profiles.find((entry) => {
		if (!entry.name.trim() || !entry.awsProfile.trim() || seen.has(entry.name)) return false;
		seen.add(entry.name);
		return sameAwsProfile(entry, found);
	});
	if (listed) return { profiles, name: listed.name };
	const name = freeProfileName(profiles, found.name);
	return { profiles: [...profiles, { ...found, name }], name };
}

/**
 * The pick a launch dialog preselects: the project's remembered pick while it
 * still names a listed entry (or None), else the agent's default, else None.
 * `remembered` undefined = the project never picked.
 */
export function preselectBedrockProfile(
	profiles: BedrockProfile[],
	defaultProfile: string | undefined,
	remembered: string | null | undefined,
): string | null {
	if (remembered === null) return null;
	if (remembered !== undefined && profiles.some((p) => p.name === remembered)) return remembered;
	return defaultProfile && profiles.some((p) => p.name === defaultProfile) ? defaultProfile : null;
}
