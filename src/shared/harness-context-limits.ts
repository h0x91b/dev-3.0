import type { HarnessUsageLimits } from "./harness-conversation";

/**
 * When the dev3 harness agent is told its context is filling (soft) and when pi compacts it (hard), as fractions of
 * the model's context window. The hard limit always stays above the soft one.
 */
export interface HarnessContextLimits {
	soft: number;
	hard: number;
	/** Where a cleanup that started at `soft` ends; absent: half the soft limit. */
	target?: number;
	/** Compact on reaching `hard`; absent: only past it, as pi compares. */
	atHard?: true;
	/** The compaction point to the token, set with the user's own token limits (`harness-context-budget.ts`): it wins over the account's pi settings, which were already weighed in. */
	hardTokens?: number;
}

/** Warn at 80 %, compact at 95 %: on a window under ~328k pi's reserve floor moves the compaction point lower ({@link effectiveHard}). */
export const DEFAULT_CONTEXT_LIMITS: HarnessContextLimits = { soft: 0.8, hard: 0.95 };

/** The defaults before sessions recorded their limits: what a session's meter lines without a record were written with. */
export const PRE_RECORD_CONTEXT_LIMITS: HarnessContextLimits = { soft: 0.6, hard: 0.85 };

const SOFT_RANGE = [0.1, 0.9] as const;
const HARD_MAX = 0.95;
/** How far above the soft limit the hard one sits at least. */
const MIN_GAP = 0.05;

const hundredths = (value: number) => Math.round(value * 100) / 100;
const wholePercent = (value: number | undefined) => (typeof value === "number" && Number.isFinite(value) ? hundredths(value) : undefined);
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const fraction = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

/**
 * The limits to use: missing or invalid values take the defaults, and every value is clamped into range. Values are
 * rounded to whole percents, the unit Settings edits; `exact` keeps values as given (overrides, token-converted ones).
 */
export function contextLimits(given: Partial<HarnessContextLimits> = {}, defaults: HarnessContextLimits = DEFAULT_CONTEXT_LIMITS, exact = false): HarnessContextLimits {
	const round = exact ? (value: number) => value : hundredths;
	const soft = round(clamp(fraction(given.soft, defaults.soft), SOFT_RANGE[0], SOFT_RANGE[1]));
	// 0.55 + 0.05 is a hair over 0.6: a point exactly the gap above must stay the number it was set to.
	const wanted = fraction(given.hard, defaults.hard);
	const hard = round(Math.min(HARD_MAX, wanted >= soft + MIN_GAP - 1e-9 ? wanted : soft + MIN_GAP));
	return { soft, hard };
}

/**
 * dev3's built-in limits for a model family, in tokens rather than percents: the same model is listed with very
 * different windows by different providers, and its price steps up at a token count, not at a share of the window.
 */
export interface ModelFamilyLimits {
	family: string;
	/** Whether a model id (the part of `provider/id` after the provider) belongs to the family. */
	matches: (modelId: string) => boolean;
	softTokens: number;
	hardTokens: number;
	/** Where a cleanup ends; absent: half the soft limit. */
	targetTokens?: number;
	/** pi compacts on reaching `hardTokens`, not one token later. */
	atHard?: true;
	/** The smallest window the limits apply on; absent: the smallest pi can compact at `hardTokens` on. */
	minWindow?: number;
	/** The account's own percents, once the user set any, replace the whole family. */
	accountFirst?: true;
}

/**
 * GPT-6.3 Astra on a ChatGPT sign-in. The backend's 272k is the window it suggests, not the most it takes (its list
 * names a larger `max_context_window`), so dev3 runs a window of its own and manages the context at fixed token counts.
 */
export const CHATGPT_ASTRA_ID = "gpt-6.3-astra";
export const CHATGPT_ASTRA_WINDOW = 600_000;
export const CHATGPT_ASTRA_LIMITS: ModelFamilyLimits = {
	family: "GPT-6.3 Astra (ChatGPT)",
	matches: (id) => id === CHATGPT_ASTRA_ID,
	softTokens: 350_000,
	hardTokens: 400_000,
	targetTokens: 160_000,
	atHard: true,
};

/** Whether a model is GPT-6.3 Astra reached through a ChatGPT sign-in; `subscriptions`: the providers signed in that way. */
export function isChatgptAstra(model: { provider: string; id: string }, subscriptions: ReadonlySet<string>): boolean {
	return CHATGPT_ASTRA_LIMITS.matches(model.id) && (model.provider === "openai" || model.provider === "openai-codex") && subscriptions.has(model.provider);
}

export const MODEL_FAMILY_LIMITS: readonly ModelFamilyLimits[] = [
	// Input and cache cost double past 272k tokens, so 70/85 of a 1.05M window would run all of compaction's lead-in at the higher price.
	{ family: "GPT Astra", matches: (id) => id.toLowerCase().includes("astra"), softTokens: 220_000, hardTokens: 300_000 },
	// The user's own points for a 1M window, whichever provider serves it; a smaller Claude window cannot hold them and keeps the percents.
	{ family: "Claude", matches: (id) => id.toLowerCase().includes("claude"), softTokens: 550_000, hardTokens: 600_000, targetTokens: 100_000, atHard: true, minWindow: 1_000_000, accountFirst: true },
];

/**
 * The family whose token limits a `provider/id` model runs on in a window: only one where pi, after its reserve floor,
 * can still compact at the family's hard limit. So the 272k listings of GPT Astra run on the account's values. With
 * `chatgptAstra` only that route's own limits count, never the family of the other Astra listings. `setting`: the
 * account's values, which an `accountFirst` family gives way to.
 */
export function modelFamily(modelKey: string | null, contextWindow: number | null | undefined, chatgptAstra = false, setting?: HarnessContextLimitsSetting | null): ModelFamilyLimits | null {
	const slash = modelKey?.indexOf("/") ?? -1;
	if (!modelKey || slash < 0 || !contextWindow) return null;
	const id = modelKey.slice(slash + 1);
	const families = chatgptAstra ? [CHATGPT_ASTRA_LIMITS] : MODEL_FAMILY_LIMITS;
	const accountSet = setting?.soft !== undefined || setting?.hard !== undefined;
	return families.find((family) => family.matches(id) && contextWindow >= familyMinWindow(family) && !(family.accountFirst && accountSet)) ?? null;
}

/** The smallest window a family's limits apply on: its own, else its hard limit plus pi's reserve floor. */
export function familyMinWindow(family: ModelFamilyLimits): number {
	return family.minWindow ?? family.hardTokens + MIN_RESERVE_TOKENS;
}

/** What the account's own pi settings say about compaction: switched off, or a `reserveTokens` that wins over dev3's hard limit. */
export interface PiOwnCompaction {
	off: boolean;
	reserve: number | null;
}

/**
 * The token points the next turn runs with on a model whose family names all of them, cleanup target included; null for
 * any other. The same limits as `recordMeterLimits`, plus the compaction point the account's own pi settings set, which a
 * record leaves null.
 */
export function familyPoints(setting: HarnessContextLimitsSetting, modelKey: string, window: number, pi: PiOwnCompaction, chatgptAstra = false): HarnessUsageLimits | null {
	if (!chatgptAstra && !modelFamily(modelKey, window, false, setting)?.targetTokens) return null;
	const set = limitsForModel(setting, modelKey, { contextWindow: window, chatgptAstra });
	if (pi.off || pi.reserve !== null) {
		return { window, cleanupAt: Math.round(set.soft * window), compactAt: pi.off || pi.reserve === null ? null : Math.max(1, window - pi.reserve) };
	}
	const acting = limitsOnWindow(set, window);
	return { window, cleanupAt: Math.round(acting.soft * window), compactAt: Math.round(acting.hard * window) };
}

/** One account's limits as the user set them (H10c): its own values, and per `provider/id` model values that win over them. */
export interface HarnessContextLimitsSetting extends Partial<HarnessContextLimits> {
	models?: Record<string, Partial<HarnessContextLimits>>;
}

export interface ModelLimitsOptions {
	/** The model's window: a family's token limits apply only where it is known and large enough ({@link familyMinWindow}). */
	contextWindow?: number | null;
	defaults?: HarnessContextLimits;
	/** False for the limits a session ran on before it recorded any: those were written without family limits. */
	families?: boolean;
	/** The model is reached the way {@link isChatgptAstra} tells. */
	chatgptAstra?: boolean;
}

/**
 * The limits one model runs with, field by field: its own override, else its family's built-in token limits as a share
 * of a window large enough for them, else the account's values, else the defaults, clamped. An `accountFirst` family
 * comes after the account's values instead.
 */
export function limitsForModel(setting: HarnessContextLimitsSetting | null | undefined, modelKey: string | null, options: ModelLimitsOptions = {}): HarnessContextLimits {
	const { contextWindow, defaults = DEFAULT_CONTEXT_LIMITS, families = true, chatgptAstra = false } = options;
	const own = modelKey ? setting?.models?.[modelKey] : undefined;
	const family = families ? modelFamily(modelKey, contextWindow, chatgptAstra, setting) : null;
	const fromFamily = family && contextWindow ? { soft: family.softTokens / contextWindow, hard: family.hardTokens / contextWindow } : undefined;
	// Overrides and family values resolve exactly (Settings keeps a token-converted value exact); account values in whole percents.
	const limits = contextLimits({ soft: own?.soft ?? fromFamily?.soft ?? wholePercent(setting?.soft), hard: own?.hard ?? fromFamily?.hard ?? wholePercent(setting?.hard) }, defaults, true);
	// The family's target belongs to its soft limit: a user's own soft limit gets half of itself, as everywhere.
	const target = family?.targetTokens && contextWindow && limits.soft === fromFamily?.soft ? family.targetTokens / contextWindow : null;
	const atHard = family?.atHard && limits.hard === fromFamily?.hard;
	return { ...limits, ...(target !== null ? { target } : {}), ...(atHard ? { atHard } : {}) };
}

/** Whether percents the user saved decide any of a model's limits: its own override, or the account's where no family replaces them. */
export function limitsSaved(setting: HarnessContextLimitsSetting | null | undefined, modelKey: string, contextWindow: number, chatgptAstra = false): boolean {
	const has = (limits: Partial<HarnessContextLimits> | null | undefined) => limits?.soft !== undefined || limits?.hard !== undefined;
	return has(setting?.models?.[modelKey]) || (has(setting) && !modelFamily(modelKey, contextWindow, chatgptAstra, setting));
}

const finiteOrNothing = (value: unknown) => (typeof value === "number" && Number.isFinite(value) ? value : undefined);

function pickLimits(value: unknown): Partial<HarnessContextLimits> {
	const raw = value && typeof value === "object" ? (value as Record<string, unknown>) : {};
	const soft = finiteOrNothing(raw.soft);
	const hard = finiteOrNothing(raw.hard);
	return { ...(soft !== undefined ? { soft } : {}), ...(hard !== undefined ? { hard } : {}) };
}

/** A stored or sent setting, keeping only well-formed numbers; anything else reads as unset. */
export function parseContextLimitsSetting(value: unknown): HarnessContextLimitsSetting {
	const raw = value && typeof value === "object" && !Array.isArray(value) ? (value as Record<string, unknown>) : {};
	const models = raw.models && typeof raw.models === "object" && !Array.isArray(raw.models) ? (raw.models as Record<string, unknown>) : {};
	const perModel = Object.fromEntries(
		Object.entries(models)
			.filter(([key]) => /^[^/\s]+\/\S+$/.test(key))
			.map(([key, limits]) => [key, pickLimits(limits)] as const),
	);
	return { ...pickLimits(raw), ...(Object.keys(perModel).length > 0 ? { models: perModel } : {}) };
}

/** What the Settings panel shows for one account: its limits, and the thresholds its own pi settings set, which win. */
export interface HarnessContextLimitsState {
	setting: HarnessContextLimitsSetting;
	/** pi's explicit `compaction.reserveTokens`: for every model, and per `provider/id`. */
	piReserve: { global: number | null; models: Record<string, number> };
}

/** pi's own default reserve: room for the reply a full request still needs (review 2690 N3). */
export const MIN_RESERVE_TOKENS = 16_384;

/**
 * pi's `reserveTokens` that makes it compact once the context passes `hard` of `contextWindow`, but never with less room
 * than pi's default reserve, capped at a quarter of a small window so that one can still fill up. `atHard`: one token
 * more, since pi compacts only past its point.
 */
export function reserveTokensFor(contextWindow: number, hard: number, atHard = false): number {
	const floor = Math.min(MIN_RESERVE_TOKENS, Math.floor(contextWindow / 4));
	return Math.max(1, floor, contextWindow - Math.floor(contextWindow * hard) + (atHard ? 1 : 0));
}

/**
 * Where pi really compacts on a window: the hard limit, or earlier where the reserve floor keeps room for the reply
 * (review 2690 N-b). Whole-token rounding alone (95 % of 1,047,576) is not earlier.
 */
export function effectiveHard(contextWindow: number, hard: number): number {
	if (!(contextWindow > 0)) return hard;
	const reserve = reserveTokensFor(contextWindow, hard);
	return reserve > contextWindow - Math.floor(contextWindow * hard) ? 1 - reserve / contextWindow : hard;
}

/** The limits as they act on one window: pi's real compaction point, and the soft limit kept at least 5 points below it. */
export function limitsOnWindow(limits: HarnessContextLimits, contextWindow: number): HarnessContextLimits {
	const hard = effectiveHard(contextWindow, limits.hard);
	return { soft: Math.min(limits.soft, Math.max(0, hundredths(hard - MIN_GAP))), hard, ...(limits.target !== undefined ? { target: limits.target } : {}) };
}
