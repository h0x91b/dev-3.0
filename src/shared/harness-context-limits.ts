/**
 * When the dev3 harness agent is told its context is filling (soft) and when pi compacts it (hard), as fractions of
 * the model's context window. The hard limit always stays above the soft one.
 */
export interface HarnessContextLimits {
	soft: number;
	hard: number;
}

export const DEFAULT_CONTEXT_LIMITS: HarnessContextLimits = { soft: 0.7, hard: 0.85 };

/** The defaults before sessions recorded their limits: what a session's meter lines without a record were written with. */
export const PRE_RECORD_CONTEXT_LIMITS: HarnessContextLimits = { soft: 0.6, hard: 0.85 };

const SOFT_RANGE = [0.1, 0.9] as const;
const HARD_MAX = 0.95;
/** How far above the soft limit the hard one sits at least. */
const MIN_GAP = 0.05;

const hundredths = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const fraction = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

/** The limits to use: missing or invalid values take the defaults, and every value is clamped into range. */
export function contextLimits(given: Partial<HarnessContextLimits> = {}, defaults: HarnessContextLimits = DEFAULT_CONTEXT_LIMITS): HarnessContextLimits {
	const soft = hundredths(clamp(fraction(given.soft, defaults.soft), SOFT_RANGE[0], SOFT_RANGE[1]));
	const hard = hundredths(clamp(fraction(given.hard, defaults.hard), soft + MIN_GAP, HARD_MAX));
	return { soft, hard };
}

/** One account's limits as the user set them (H10c): its own values, and per `provider/id` model values that win over them. */
export interface HarnessContextLimitsSetting extends Partial<HarnessContextLimits> {
	models?: Record<string, Partial<HarnessContextLimits>>;
}

/** The limits one model runs with: its own values, else the account's, else the defaults, clamped. */
export function limitsForModel(
	setting: HarnessContextLimitsSetting | null | undefined,
	modelKey: string | null,
	defaults: HarnessContextLimits = DEFAULT_CONTEXT_LIMITS,
): HarnessContextLimits {
	const own = modelKey ? setting?.models?.[modelKey] : undefined;
	return contextLimits({ soft: own?.soft ?? setting?.soft, hard: own?.hard ?? setting?.hard }, defaults);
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
 * than pi's default reserve, capped at a quarter of a small window so that one can still fill up.
 */
export function reserveTokensFor(contextWindow: number, hard: number): number {
	const floor = Math.min(MIN_RESERVE_TOKENS, Math.floor(contextWindow / 4));
	return Math.max(1, floor, contextWindow - Math.floor(contextWindow * hard));
}

/** Where pi really compacts on a window: the hard limit, or earlier where the reserve floor keeps room for the reply (review 2690 N-b). */
export function effectiveHard(contextWindow: number, hard: number): number {
	if (!(contextWindow > 0)) return hard;
	return Math.min(hard, 1 - reserveTokensFor(contextWindow, hard) / contextWindow);
}

/** The limits as they act on one window: pi's real compaction point, and the soft limit kept at least 5 points below it. */
export function limitsOnWindow(limits: HarnessContextLimits, contextWindow: number): HarnessContextLimits {
	const hard = effectiveHard(contextWindow, limits.hard);
	return { soft: Math.min(limits.soft, Math.max(0, hundredths(hard - MIN_GAP))), hard };
}
