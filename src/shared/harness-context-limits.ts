/**
 * When the dev3 harness agent is told its context is filling (soft) and when pi compacts it (hard), as fractions of
 * the model's context window. The hard limit always stays above the soft one.
 */
export interface HarnessContextLimits {
	soft: number;
	hard: number;
}

export const DEFAULT_CONTEXT_LIMITS: HarnessContextLimits = { soft: 0.6, hard: 0.85 };

const SOFT_RANGE = [0.1, 0.9] as const;
const HARD_MAX = 0.95;
/** How far above the soft limit the hard one sits at least. */
const MIN_GAP = 0.05;

const hundredths = (value: number) => Math.round(value * 100) / 100;
const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value));
const fraction = (value: unknown, fallback: number) => (typeof value === "number" && Number.isFinite(value) ? value : fallback);

/** The limits to use: missing or invalid values take the defaults, and every value is clamped into range. */
export function contextLimits(given: Partial<HarnessContextLimits> = {}): HarnessContextLimits {
	const soft = hundredths(clamp(fraction(given.soft, DEFAULT_CONTEXT_LIMITS.soft), SOFT_RANGE[0], SOFT_RANGE[1]));
	const hard = hundredths(clamp(fraction(given.hard, DEFAULT_CONTEXT_LIMITS.hard), soft + MIN_GAP, HARD_MAX));
	return { soft, hard };
}

/** pi's `reserveTokens` that makes it compact once the context passes `hard` of `contextWindow`. */
export function reserveTokensFor(contextWindow: number, hard: number): number {
	return Math.max(1, contextWindow - Math.floor(contextWindow * hard));
}
