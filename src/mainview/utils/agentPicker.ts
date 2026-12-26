import type { AgentConfiguration, CodingAgent, FavoriteAgentConfig } from "../../shared/types";
import { DEFAULT_AGENTS, remapRetiredConfigId } from "../../shared/types";
import { isFavorite, orderFavorites } from "../../shared/favorites";
import { modelRolesForAgent, type CatalogProviderKind } from "../../shared/model-catalog";
import { unconnectedRecommendations, type RecommendedModel } from "../../shared/recommended-models";
import { offeredConfigurations, type OfferOptions } from "../../shared/superseded-models";
import { AGENT_CHOSEN_MODEL_SLUGS, modelReleaseDate } from "../../shared/model-release-dates";
import { findAgentConfig, isLiveModelConfig, liveSelectorRef, parseLiveModelConfigId } from "../../shared/agent-live-models";
import { DEV3_AGENT_ID } from "../../shared/dev3-agent";
import { modelKey } from "../harness/model-routes";
import { sameModelOn, type HarnessThinkingLevel } from "../../shared/harness-conversation";
import { translate } from "../i18n";
import { bedrockGeoLabel } from "./bedrock-geo";

/**
 * Presentation helpers for the Provider → Model → Mode launch picker.
 *
 * This is a **UI-only decomposition** of the flat preset list: it groups an
 * agent's `configurations` by model and derives a clean "mode" leaf label, so
 * the picker can cascade instead of showing one 21-row dropdown. The selected
 * leaf is still a plain `configId` — nothing here changes storage or command
 * resolution. See docs/ux/feature-plans/agent-picker-provider-model-mode.md.
 */

/** Clean 2nd-field ("Model") labels for the model strings shipped in
 *  DEFAULT_AGENTS. Keyed by the raw `config.model` value. Unknown models fall
 *  back to `prettifyModel`. Provider is already the 1st field, so labels omit
 *  the vendor prefix (e.g. "Opus 4.8", not "Claude Opus 4.8"). */
export const MODEL_GROUP_LABELS: Record<string, string> = {
	// Claude
	"claude-fable-5-2[1m]": "Fable 5.2",
	"claude-fable-5-1[1m]": "Fable 5.1",
	"claude-fable-5": "Fable 5",
	"claude-opus-5-6[1m]": "Opus 5.6",
	"claude-opus-5-5[1m]": "Opus 5.5",
	"claude-opus-5[1m]": "Opus 5",
	"claude-opus-4-8[1m]": "Opus 4.8",
	"claude-sonnet-5-6": "Sonnet 5.6",
	"claude-sonnet-5-5": "Sonnet 5.5",
	"claude-sonnet-5": "Sonnet 5",
	"claude-haiku-5-5": "Haiku 5.5",
	"claude-opus-4-7[1m]": "Opus 4.7",
	// Codex
	"gpt-6.3-astra": "GPT-6.3 Astra",
	"gpt-6.2-astra": "GPT-6.2 Astra",
	"gpt-6.2-sol": "GPT-6.2 Sol",
	"gpt-6.1-terra": "GPT-6.1 Terra",
	"gpt-6.1-sol": "GPT-6.1 Sol",
	"gpt-6-sol": "GPT-6 Sol",
	"gpt-6-astra": "GPT-6 Astra",
	"gpt-6-luna": "GPT-6 Luna",
	"gpt-5.6-sol": "GPT-5.6 Sol",
	"gpt-5.6-terra": "GPT-5.6 Terra",
	"gpt-5.6-luna": "GPT-5.6 Luna",
	"gpt-5.5": "GPT-5.5",
	"gpt-5.3-codex": "GPT-5.3 Codex",
	// Gemini
	"gemini-3.1-pro-preview": "Gemini 3.1 Pro",
	"gemini-3-flash-preview": "Gemini 3 Flash",
	"gemini-3.1-flash-lite-preview": "Gemini 3.1 Flash Lite",
	// Antigravity
	"gemini-4-neon": "Neon",
	"gemini-4-carbon": "Carbon",
	"gemini-4-argon": "Argon",
	"gemini-4-hydrogen": "Hydrogen",
	// Cursor Agent
	"claude-opus-5-thinking-high": "Opus 5",
	"claude-sonnet-5-thinking-high": "Sonnet 5",
	"gpt-5.6-sol-xhigh": "GPT-5.6 Sol",
	"cursor-grok-4.6-high-fast": "Grok 4.6",
	"gemini-3.7-flash-high": "Gemini 3.7 Flash",
	"gemini-3.8-flash-high": "Gemini 3.8 Flash",
	"composer-2.5": "Composer 2.5",
	// OpenCode (namespaced)
	"anthropic/claude-opus-4-6": "Opus 4.6",
	"anthropic/claude-sonnet-4-6": "Sonnet 4.6",
	"anthropic/claude-haiku-4-5": "Haiku 4.5",
	"openai/gpt-5.5": "GPT-5.5",
	"openai/gpt-5.3-codex": "GPT-5.3 Codex",
	"opencode/big-pickle": "Big Pickle",
};

const PERMISSION_MODE_LABELS: Record<string, string> = {
	auto: "Auto",
	bypassPermissions: "Bypass",
	plan: "Plan",
	acceptEdits: "Accept Edits",
	dontAsk: "Don't Ask",
	default: "Default",
};

const EFFORT_LABELS: Record<string, string> = {
	low: "Low",
	medium: "Medium",
	high: "High",
	xhigh: "X-High",
};

/** Agents whose CLI is installed first, each group in its original order. An agent with no
 *  availability result yet counts as installed, so the list does not jump while the check runs. */
export function installedAgentsFirst<T extends { id: string }>(
	agents: T[],
	availability: { agentId: string; installed: boolean }[],
): T[] {
	const missing = (agent: T) => availability.some((a) => a.agentId === agent.id && !a.installed);
	return [...agents.filter((a) => !missing(a)), ...agents.filter(missing)];
}

/** Best-effort prettifier for a model string not in MODEL_GROUP_LABELS.
 *  Strips a `[duration]` suffix and a `vendor/` prefix, drops `-preview`/
 *  `-thinking`, and title-cases the remainder. Never throws. */
export function prettifyModel(model: string): string {
	const noDuration = model.replace(/\[[^\]]+\]/g, "");
	const scoped = noDuration.split("/").pop() ?? noDuration;
	const withoutQualifiers = scoped
		.replace(/-preview/gi, "")
		.replace(/-thinking/gi, "");
	const gptMatch = withoutQualifiers.match(/^gpt[-_]([0-9]+(?:\.[0-9]+)*)(?:[-_](.+))?$/i);
	if (gptMatch) {
		const variant = (gptMatch[2] ?? "")
			.replace(/[-_]+/g, " ")
			.trim()
			.replace(/\b\w/g, (ch) => ch.toUpperCase());
		return `GPT-${gptMatch[1]}${variant ? ` ${variant}` : ""}`;
	}
	const cleaned = withoutQualifiers
		.replace(/[-_]+/g, " ")
		.trim();
	if (!cleaned) return model;
	return cleaned.replace(/\b\w/g, (ch) => ch.toUpperCase());
}

/** The 2nd-field ("Model") group label for a single preset.
 *  A preset that pins no model is not a model of its own — it lets the agent's
 *  CLI choose — so it gets the localized "Agent's own default" label instead of
 *  sitting among the real model names. `translate` (not `useT`) because this
 *  module is a pure util with no React context. */
export function getModelGroupLabel(config: AgentConfiguration): string {
	if (config.groupLabel) return config.groupLabel;
	// A preset bound to model roles has no single model to name the group after —
	// its "model" is a set, so the preset's own name is the honest label.
	if (config.modelRoles && Object.keys(config.modelRoles).length > 0) return config.name;
	if (config.model) return MODEL_GROUP_LABELS[config.model] ?? prettifyModel(config.model);
	return translate("launch.modelAgentDefault");
}

/** Remove the group label from a preset name and tidy leftover punctuation,
 *  so a name like "GPT-5.5 Heavy Bypass" (group "GPT-5.5") reads "Heavy Bypass"
 *  and "Default (Fable 5)" (group "Fable 5") reads "Default". */
function stripGroupFromName(name: string, group: string): string {
	let out = name;
	if (group) out = out.split(group).join("");
	out = out
		.replace(/\(\s*[,;]?\s*\)/g, "") // empty "()" / "( , )"
		.replace(/\(\s*[,;]\s*/g, "(") // "( , X" -> "(X"
		.replace(/\s*[,;]\s*\)/g, ")") // "X , )" -> "X)"
		.replace(/\(\s+/g, "(")
		.replace(/\s+\)/g, ")")
		.replace(/\s{2,}/g, " ")
		.replace(/^[\s·,;/-]+|[\s·,;/-]+$/g, "")
		.trim();
	return out;
}

/** The 3rd-field ("Mode") leaf label for a single preset.
 *  Prefers an explicit `modeLabel`, then a label built from the structured
 *  `permissionMode`+`effort` fields (Claude/Gemini/Cursor), then the preset
 *  name with its model stripped (Codex/OpenCode, which encode mode in args). */
export function getModeLeafLabel(config: AgentConfiguration): string {
	if (config.modeLabel) return config.modeLabel;
	if (config.permissionMode || config.effort) {
		const mode = PERMISSION_MODE_LABELS[config.permissionMode ?? "default"] ?? config.permissionMode ?? "Default";
		const effort = config.effort ? (EFFORT_LABELS[config.effort] ?? config.effort) : "";
		return effort ? `${mode} · ${effort}` : mode;
	}
	const stripped = stripGroupFromName(config.name, getModelGroupLabel(config));
	return stripped || config.name;
}

/**
 * Who serves the models a preset is bound to, for the caption under a Model
 * option. A provider is a property of the model, never a field the user picks
 * (AGENTS.md § Model routing glossary), so it is shown and never selected.
 *
 * Null for a preset with no catalog bindings: dev3 knows a built-in preset's
 * model name but not who is behind it, and inventing a vendor would be a guess.
 * A preset whose roles span several providers names them all — that mix is the
 * whole point of roles, and collapsing it to one name would misreport it.
 */
export function providerCaptionForConfig(
	config: AgentConfiguration,
	catalog: { providers: { id: string; label: string }[]; models: { id: string; providerId: string }[] } | null,
): string | null {
	const bound = Object.values(config.modelRoles ?? {});
	if (!catalog || bound.length === 0) return null;
	const labels: string[] = [];
	for (const modelId of bound) {
		const model = catalog.models.find((m) => m.id === modelId);
		const label = model && catalog.providers.find((p) => p.id === model.providerId)?.label;
		if (label && !labels.includes(label)) labels.push(label);
	}
	return labels.length > 0 ? labels.join(" · ") : null;
}

export interface PickerGroup {
	/** The 2nd-field label. */
	label: string;
	/** Presets in this model group, in their declared order. */
	configs: AgentConfiguration[];
	/** Set when the group is an *offer* rather than a preset: a model dev3
	 *  recommends but the user has not connected, so there is nothing to launch
	 *  yet and `configs` is empty. Rendered disabled; clicking it starts the
	 *  connect flow. */
	locked?: RecommendedModel;
	/** True when the signed-in account cannot select this model (its slug is
	 *  absent from the agent CLI's account catalog — see resolveModelAvailability).
	 *  Rendered disabled with an "unavailable" caption. Never set while
	 *  availability is unknown, so a failed probe flags nothing. */
	unavailable?: boolean;
}

/** Value of the Model field's always-present "connect a provider" row. Not a
 *  model — picking it opens the connect flow and leaves the selection alone. */
export const CONNECT_PROVIDER_VALUE = "__dev3-connect-provider__";

/**
 * The models dev3 offers this agent but the user has not connected.
 *
 * Empty for an agent dev3 cannot route (no roles = no way to put another
 * model behind it), and empty once the user has any provider of their own —
 * `unconnectedRecommendations` owns that rule.
 *
 * Also empty while the catalog is still loading (`null`): showing offers and
 * then yanking them a frame later is worse than showing them a frame late.
 */
export function lockedModelGroups(
	agent: CodingAgent | undefined | null,
	catalog: { providers: { id: string; kind: CatalogProviderKind }[]; models: { providerId: string; modelId: string }[] } | null,
): PickerGroup[] {
	if (!agent || !catalog) return [];
	if (modelRolesForAgent(agent.baseCommand).length === 0) return [];
	const taken = new Set(buildPickerGroups(agent).map((group) => group.label));
	return unconnectedRecommendations(catalog)
		.filter((model) => !taken.has(model.label))
		.map((model) => ({ label: model.label, configs: [], locked: model }));
}

/** A preset whose model dev3 routes itself (role-bound) or serves through the
 *  pxpipe proxy — its `model` need not appear in the agent's native account
 *  catalog, so the availability filter leaves it alone. */
function isRoutedConfig(config: AgentConfiguration): boolean {
	return (!!config.modelRoles && Object.keys(config.modelRoles).length > 0) || config.requiresPxpipeProxy === true;
}

const curatedRankByAgent = new Map<string, Map<string, number>>();

/** Each built-in preset's index in DEFAULT_AGENTS. Breaks release-date ties and
 *  orders the modes inside a group. Stored order can't be trusted for this:
 *  merging appends every preset a release adds to the tail of agents.json. */
function curatedPresetRank(agentId: string): Map<string, number> {
	let rank = curatedRankByAgent.get(agentId);
	if (!rank) {
		const def = DEFAULT_AGENTS.find((a) => a.id === agentId);
		rank = new Map((def?.configurations ?? []).map((c, index) => [c.id, index]));
		curatedRankByAgent.set(agentId, rank);
	}
	return rank;
}

/** Where a group sits before release dates are compared: "let the agent pick"
 *  first, then real models by date, then everything without a native date
 *  (unknown models, role-bound and proxy-gated presets). */
function groupTier(configs: AgentConfiguration[]): number {
	// Live models arrive newest first; they lead, ahead of "let the agent pick".
	if (configs.every(isLiveModelConfig)) return -1;
	if (configs.every((c) => !isRoutedConfig(c) && (!c.model || AGENT_CHOSEN_MODEL_SLUGS.has(c.model)))) return 0;
	return newestReleaseDate(configs) ? 1 : 2;
}

function newestReleaseDate(configs: AgentConfiguration[]): string {
	let newest = "";
	for (const config of configs) {
		const date = isRoutedConfig(config) ? undefined : modelReleaseDate(config.model);
		if (date && date > newest) newest = date;
	}
	return newest;
}

/** Group an agent's configurations by model into ordered picker groups, newest
 *  model first by `MODEL_RELEASE_DATES`. Same-day models and the modes inside a
 *  group follow the curated DEFAULT_AGENTS order; presets dev3 does not ship
 *  follow the built-in ones in stored order (both sorts are stable).
 *
 *  `unavailableModels` (raw preset `model` slugs the account cannot select, from
 *  the `getAgentAvailableModels` probe) marks a group `unavailable` when every one
 *  of its presets pins such a model. Null/undefined — the common case, and every
 *  case where availability is unknown — marks nothing.
 *
 *  Presets on superseded models are left out unless `offer` keeps them; "all" lists every preset. */
export function buildPickerGroups(
	agent: CodingAgent | undefined | null,
	unavailableModels?: Pick<ReadonlySet<string>, "has"> | null,
	offer: OfferOptions | "all" = {},
): PickerGroup[] {
	if (!agent) return [];
	const rank = curatedPresetRank(agent.id);
	const rankOf = (config: AgentConfiguration) => rank.get(config.id) ?? Number.MAX_SAFE_INTEGER;
	const listed = offer === "all" ? agent.configurations : offeredConfigurations(agent, offer);
	const curated = [...listed].sort((a, b) => rankOf(a) - rankOf(b));
	const order: string[] = [];
	const byLabel = new Map<string, AgentConfiguration[]>();
	for (const config of curated) {
		const label = getModelGroupLabel(config);
		let bucket = byLabel.get(label);
		if (!bucket) {
			bucket = [];
			byLabel.set(label, bucket);
			order.push(label);
		}
		bucket.push(config);
	}
	const sortKey = new Map(
		order.map((label) => {
			const configs = byLabel.get(label) as AgentConfiguration[];
			return [label, { tier: groupTier(configs), date: newestReleaseDate(configs) }] as const;
		}),
	);
	order.sort((a, b) => {
		const ka = sortKey.get(a)!;
		const kb = sortKey.get(b)!;
		if (ka.tier !== kb.tier) return ka.tier - kb.tier;
		return ka.date === kb.date ? 0 : ka.date < kb.date ? 1 : -1;
	});
	return order.map((label) => {
		const configs = byLabel.get(label) as AgentConfiguration[];
		// A group is unavailable only when every preset in it pins a model the
		// account lacks. A routed/pxpipe preset is exempt (its model need not be in
		// the account's native catalog), and its presence keeps the whole group
		// selectable — mirrors the backend's exemption in resolveModelAvailability.
		const unavailable =
			!!unavailableModels &&
			configs.every((c) => !!c.model && !isRoutedConfig(c) && unavailableModels.has(c.model));
		return { label, configs, unavailable };
	});
}

/** True when a Model group is entirely gated behind the pxpipe token-saving
 *  proxy (every preset in it sets `requiresPxpipeProxy`). The "Fable 5 (cost
 *  trick)" group is the only such group today — used to disable its Model
 *  option until the proxy is enabled in Settings. */
export function groupRequiresPxpipeProxy(group: PickerGroup): boolean {
	return group.configs.length > 0 && group.configs.every((c) => c.requiresPxpipeProxy === true);
}

/** The group label that owns a given configId (for decomposing a stored
 *  selection back into the cascade's 2nd field). Null when not found. */
export function groupLabelForConfig(agent: CodingAgent | undefined | null, configId: string | null | undefined): string | null {
	if (!agent || !configId) return null;
	const config = agent.configurations.find((c) => c.id === configId);
	return config ? getModelGroupLabel(config) : null;
}

/** Signature used to preserve the "kind" of mode across a model change. */
function modeSignature(config: AgentConfiguration): string {
	return `${config.permissionMode ?? "default"}|${config.effort ?? ""}`;
}

function comparableModeLabel(config: AgentConfiguration): string {
	return getModeLeafLabel(config).replace(/\s+[—-]\s+Default$/, "");
}

/**
 * When the user changes the Model field, choose which preset in the new group
 * to select. Preserves the current mode *kind* (lazy-human, bible §1.0):
 *   1. exact permissionMode+effort signature,
 *   2. same permissionMode (effort differs — e.g. Fable 5 has no effort tiers),
 *   3. same derived leaf label (for arg-encoded agents with no structured fields),
 *   4. the group's first preset.
 * Returns null only when the group is empty.
 */
export function pickConfigForModelChange(
	group: PickerGroup,
	previous: AgentConfiguration | null | undefined,
): AgentConfiguration | null {
	if (group.configs.length === 0) return null;
	if (!previous) return group.configs[0];

	// Live-model rows are the agent's own presets under another model: the same
	// preset is the same mode, whatever its fields can or cannot tell apart.
	const presetOf = (config: AgentConfiguration) => parseLiveModelConfigId(config.id)?.presetId ?? config.id;
	const samePreset = group.configs.find((c) => presetOf(c) === presetOf(previous));
	if (samePreset) return samePreset;

	const hasStructuredMode = previous.permissionMode != null || previous.effort != null;
	if (hasStructuredMode) {
		const prevSig = modeSignature(previous);
		const exact = group.configs.find((c) => modeSignature(c) === prevSig);
		if (exact) return exact;

		const prevMode = previous.permissionMode ?? "default";
		const sameMode = group.configs.find((c) => (c.permissionMode ?? "default") === prevMode);
		if (sameMode) return sameMode;
	}

	const prevLeaf = comparableModeLabel(previous);
	const sameLeaf = group.configs.find((c) => comparableModeLabel(c) === prevLeaf);
	if (sameLeaf) return sameLeaf;

	return group.configs[0];
}

/** A favorite resolved to a currently-renderable quick-pick chip. */
export interface FavoriteChip {
	agentId: string;
	/** Resolved (deprecation-remapped) configId — used when clicking to select. */
	configId: string;
	/** Original stored configId — used to remove the favorite (matches storage). */
	storedConfigId: string;
	/** "Provider · Model · Mode" label. */
	label: string;
	/** dev3's own harness: the effort saved with the combo (the menu names it). */
	harnessThinkingLevel?: HarnessThinkingLevel;
	/** The account saved with the combo, as stored. Personal: the menu masks it. */
	account?: string;
}

/**
 * Turn stored favorites into ordered, renderable chips for the launch picker.
 * Ordered by usage (most-used first, then most-recent), each stored `configId`
 * is deprecation-remapped and resolved against the live agents; entries that no
 * longer resolve are **dropped from display** (never mutated in storage), and
 * duplicates that collapse onto the same live (agentId, configId) are de-duped
 * keeping the higher-ranked one. A live model the agent's loaded list keys under another provider resolves to that
 * listed entry. Provider is always included because model names
 * collide across providers (e.g. Opus 4.6, GPT-5.3 Codex).
 */
export function resolveFavoriteChips(
	favorites: FavoriteAgentConfig[],
	agents: CodingAgent[],
): FavoriteChip[] {
	const ordered = orderFavorites(favorites);
	const seen = new Set<string>();
	const chips: Array<FavoriteChip & { modelLabel: string; modeLabel: string; provider: string | null }> = [];
	for (const fav of ordered) {
		const agent = agents.find((a) => a.id === fav.agentId);
		if (!agent) continue;
		const remapped = remapRetiredConfigId(fav.configId) ?? fav.configId;
		const relisted = listedLiveConfigId(agent, remapped);
		// The favorite saved under the listed key is the one its launches count toward, so it is the row shown.
		if (relisted && isFavorite(favorites, agent.id, relisted, fav.harnessThinkingLevel, fav.account)) continue;
		const config = findAgentConfig(agent, relisted ?? remapped);
		if (!config) continue;
		// The config's own id: a region pinned before the agent left Bedrock is gone from it.
		const resolvedConfigId = config.id;
		const key = `${agent.id} ${resolvedConfigId} ${fav.harnessThinkingLevel ?? ""} ${fav.account ?? ""}`;
		if (seen.has(key)) continue;
		seen.add(key);
		chips.push({
			agentId: agent.id,
			configId: resolvedConfigId,
			storedConfigId: fav.configId,
			label: "",
			modelLabel: getModelGroupLabel(config),
			modeLabel: [getModeLeafLabel(config), config.bedrockGeo && bedrockGeoLabel(config.bedrockGeo)].filter(Boolean).join(" · "),
			provider: liveSelectorRef(parseLiveModelConfigId(resolvedConfigId)?.selector)?.provider ?? null,
			...(fav.harnessThinkingLevel ? { harnessThinkingLevel: fav.harnessThinkingLevel } : {}),
			...(fav.account ? { account: fav.account } : {}),
		});
	}
	// Two rows that would read the same (one model id under two provider keys, neither listed) name their provider.
	const plain = (chip: (typeof chips)[number]) => `${chip.agentId} ${chip.modelLabel} ${chip.modeLabel} ${chip.harnessThinkingLevel ?? ""} ${chip.account ?? ""}`;
	const counts = new Map<string, number>();
	for (const chip of chips) counts.set(plain(chip), (counts.get(plain(chip)) ?? 0) + 1);
	return chips.map((entry) => {
		const { modelLabel, modeLabel, provider, ...chip } = entry;
		const agentName = agents.find((a) => a.id === chip.agentId)?.name ?? chip.agentId;
		const model = provider && (counts.get(plain(entry)) ?? 0) > 1 ? `${modelLabel} · ${provider}` : modelLabel;
		return { ...chip, label: `${agentName} · ${model} · ${modeLabel}` };
	});
}

/**
 * A live-model configId as the agent's loaded list keys it: the same model under another provider key when exactly one
 * listed entry has its id (`sameModelOn`), so a favorite applies and reads as the model the account really serves.
 * Undefined when the list holds it as is, or does not hold it at all.
 */
function listedLiveConfigId(agent: CodingAgent, configId: string): string | undefined {
	if (agent.configurations.some((config) => config.id === configId)) return undefined;
	const live = parseLiveModelConfigId(configId);
	const wanted = liveSelectorRef(live?.selector);
	if (!live || !wanted) return undefined;
	const listed = agent.configurations.flatMap((config) => {
		const pick = parseLiveModelConfigId(config.id);
		const ref = pick?.presetId === live.presetId ? liveSelectorRef(pick.selector) : null;
		return ref ? [{ ...ref, configId: config.id }] : [];
	});
	// dev3 lists every account's models at once, so one id under two providers can be two different bills.
	if (agent.id === DEV3_AGENT_ID) return listed.find((model) => modelKey(model) === modelKey(wanted))?.configId;
	return sameModelOn(listed, wanted)?.configId;
}
