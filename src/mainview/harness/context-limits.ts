import { activeBudget, answerReserve, type BudgetField, BUDGET_FIELDS, budgetOnModel, budgetProblems, type HarnessContextBudget, type HarnessContextBudgets, MIN_COMPACT_BUDGET, MIN_TARGET_BUDGET, type ModelContext } from "../../shared/harness-context-budget";
import type { HarnessModelOption } from "../../shared/harness-conversation";

/** The model as the chat's next turn runs it: under the user's own token limits its window is their ceiling. */
export function withBudget(model: HarnessModelOption | undefined, budgets: HarnessContextBudgets | null | undefined): HarnessModelOption | undefined {
	const budget = activeBudget(budgets);
	if (!budget || !model?.context) return model;
	const { ceiling, cleanup, compactAt } = budgetOnModel(budget, model.context);
	return { ...model, contextWindow: ceiling, limits: { window: ceiling, cleanupAt: cleanup, compactAt } };
}

/** An exact token count as the locale groups it, so a six-digit number reads at a glance. */
export const formatExact = (tokens: number, locale: string): string => new Intl.NumberFormat(locale).format(tokens);

/** How far one move of a limit's slider goes. */
export const LIMIT_STEP = 5_000;

const under = (tokens: number) => Math.ceil(tokens / LIMIT_STEP - 1) * LIMIT_STEP;
const over = (tokens: number) => Math.floor(tokens / LIMIT_STEP + 1) * LIMIT_STEP;

export interface LimitRange {
	min: number;
	max: number;
}

/** How far each point may go while the other three stay: in order, room kept for the answer, never past what the model may be given. */
export function limitRanges({ target, cleanup, compact, ceiling }: HarnessContextBudget, model: ModelContext): Record<BudgetField, LimitRange> {
	const room = (most: number) => most - Math.max(answerReserve(most), model.pi.reserve ?? 0);
	let lowest = over(compact);
	while (lowest < model.most && room(lowest) < compact) lowest += LIMIT_STEP;
	return {
		target: { min: MIN_TARGET_BUDGET, max: under(cleanup) },
		cleanup: { min: over(target), max: under(compact) },
		compact: { min: Math.max(MIN_COMPACT_BUDGET, over(cleanup)), max: under(room(ceiling) + 1) },
		ceiling: { min: Math.min(lowest, model.most), max: model.most },
	};
}

/** Where a slider stops: every step up to the model's exact maximum, and the exact numbers of its own, which may lie between two. */
export function limitStops(most: number, exact: readonly number[]): number[] {
	const steps = Array.from({ length: Math.floor(most / LIMIT_STEP) + 1 }, (_, index) => index * LIMIT_STEP);
	return [...new Set([...steps, ...exact, most])].sort((a, b) => a - b);
}

/** The stop nearest `wanted` the range allows; `current` where it allows none. */
export function allowedStop(stops: readonly number[], wanted: number, { min, max }: LimitRange, current: number): number {
	const open = stops.filter((stop) => stop >= min && stop <= max);
	if (!open.length || (wanted > current && open[open.length - 1] < current) || (wanted < current && open[0] > current)) return current;
	return open.reduce((best, stop) => (Math.abs(stop - wanted) < Math.abs(best - wanted) ? stop : best));
}

/**
 * The set to store once `moved` is applied over `stored`: every other point keeps its stored number unless that breaks
 * the order or stops a moved point from acting where the user put it; then as few as possible take `fitted`, what they
 * run at on `model` today. Null: no such set may be saved.
 */
export function mergeLimits(stored: HarnessContextBudget, moved: Partial<HarnessContextBudget>, fitted: HarnessContextBudget, model: ModelContext): HarnessContextBudget | null {
	const isMoved = (field: BudgetField) => moved[field] !== undefined;
	const rest = BUDGET_FIELDS.filter((field) => !isMoved(field));
	const choices = rest.reduce<BudgetField[][]>((sets, field) => [...sets, ...sets.map((set) => [...set, field])], [[]]).sort((a, b) => a.length - b.length);
	for (const replaced of choices) {
		const next = { ...stored, ...moved };
		for (const field of replaced) next[field] = fitted[field];
		if (Object.keys(budgetProblems(next)).length > 0) continue;
		const acting = budgetOnModel(next, model);
		if (BUDGET_FIELDS.every((field) => !isMoved(field) || acting[field] === moved[field])) return next;
	}
	return null;
}
