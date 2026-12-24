/**
 * The user's own context limits for dev3 chats, in tokens: one shared set for every chat, and an exception one chat may
 * hold. Neither is kept per model; {@link budgetOnModel} fits a set to the model a turn runs, on the host, in the worker
 * and in the composer alike. The stored numbers never change to suit a smaller model.
 */
import { CHATGPT_ASTRA_WINDOW, type HarnessContextLimits, type HarnessContextLimitsSetting, limitsForModel, limitsOnWindow, limitsSaved, MIN_RESERVE_TOKENS, type PiOwnCompaction, reserveTokensFor } from "./harness-context-limits";

export interface HarnessContextBudget {
	/** A cleanup ends at or under it. */
	target: number;
	/** A reply at or over it starts a cleanup: the agent clears old results itself. */
	cleanup: number;
	/** The conversation is summarized automatically on reaching it. */
	compact: number;
	/** The most one request may hold, the room for its answer included. */
	ceiling: number;
}

export type BudgetField = keyof HarnessContextBudget;
export const BUDGET_FIELDS: readonly BudgetField[] = ["target", "cleanup", "compact", "ceiling"];

/** What one chat has: every chat's set, and its own, which wins. Null: not set. */
export interface HarnessContextBudgets {
	shared: HarnessContextBudget | null;
	chat: HarnessContextBudget | null;
}

export type BudgetScope = "shared" | "chat";

export const activeBudget = (budgets: HarnessContextBudgets | null | undefined): HarnessContextBudget | null => budgets?.chat ?? budgets?.shared ?? null;

export const sameBudget = (a: HarnessContextBudget | null, b: HarnessContextBudget | null): boolean =>
	a === b || (a !== null && b !== null && BUDGET_FIELDS.every((field) => a[field] === b[field]));

/** The instructions and tools alone take tens of thousands of tokens: a lower compaction point would compact on every request. */
export const MIN_COMPACT_BUDGET = 40_000;
export const MIN_TARGET_BUDGET = 10_000;
/** Above any window a provider lists: only a typing slip is larger. */
export const MAX_BUDGET = 10_000_000;

/** What must stay free above the compaction point for the answer: pi's own reserve, a quarter of a small window. */
export const answerReserve = (ceiling: number): number => Math.min(MIN_RESERVE_TOKENS, Math.floor(ceiling / 4));

export type BudgetProblem = { kind: "number" } | { kind: "min"; tokens: number } | { kind: "max"; tokens: number } | { kind: "below"; field: BudgetField } | { kind: "reserve"; tokens: number };

/** What is wrong with each number; empty when the set may be saved. The same check runs in the composer and on the host. */
export function budgetProblems(budget: { [K in BudgetField]: unknown }): Partial<Record<BudgetField, BudgetProblem>> {
	const problems: Partial<Record<BudgetField, BudgetProblem>> = {};
	const valid = (field: BudgetField): number | null => {
		const value = budget[field];
		if (typeof value === "number" && Number.isSafeInteger(value) && value > 0) return value;
		problems[field] = { kind: "number" };
		return null;
	};
	const target = valid("target");
	const cleanup = valid("cleanup");
	const compact = valid("compact");
	const ceiling = valid("ceiling");
	if (ceiling !== null && ceiling > MAX_BUDGET) problems.ceiling = { kind: "max", tokens: MAX_BUDGET };
	if (compact !== null && compact < MIN_COMPACT_BUDGET) problems.compact = { kind: "min", tokens: MIN_COMPACT_BUDGET };
	else if (compact !== null && ceiling !== null && compact > ceiling - answerReserve(ceiling)) problems.compact = { kind: "reserve", tokens: answerReserve(ceiling) };
	if (cleanup !== null && compact !== null && cleanup >= compact) problems.cleanup = { kind: "below", field: "compact" };
	if (target !== null && target < MIN_TARGET_BUDGET) problems.target = { kind: "min", tokens: MIN_TARGET_BUDGET };
	else if (target !== null && cleanup !== null && target >= cleanup) problems.target = { kind: "below", field: "cleanup" };
	return problems;
}

/** A stored or sent set; anything incomplete or out of order reads as not set. */
export function parseContextBudget(value: unknown): HarnessContextBudget | null {
	if (!value || typeof value !== "object") return null;
	const { target, cleanup, compact, ceiling } = value as Record<BudgetField, unknown>;
	const budget = { target, cleanup, compact, ceiling };
	return Object.keys(budgetProblems(budget)).length === 0 ? (budget as HarnessContextBudget) : null;
}

/** Who names the most tokens a model may be given. */
export type WindowSource =
	/** The model's listed window. */
	| "window"
	/** The maximum the account's own model list names. */
	| "listed"
	/** Nobody published one: dev3's own window. */
	| "dev3"
	/** The provider refused more. */
	| "refused";

/** Why a number differs from the stored one: what the model may be given, or the account's own pi reserve. */
export type AdjustReason = WindowSource | "pi";

/** One model as an account runs it: dev3's standard limits, what custom ones may reach, and the account's pi settings. */
export interface ModelContext {
	standard: HarnessContextBudget;
	/** `standard` comes from percents the user saved for the account or the model, so no reset in a chat changes it. */
	saved?: true;
	most: number;
	mostFrom: WindowSource;
	pi: PiOwnCompaction;
}

/** The most GPT-6.3 Astra on a ChatGPT sign-in may be given, by what is known: a refusal, the listed maximum, or dev3's window. */
export function astraMost(listedMax: number | undefined, refused: number | undefined): { most: number; mostFrom: WindowSource } {
	const most = listedMax ?? CHATGPT_ASTRA_WINDOW;
	if (refused !== undefined && refused < most) return { most: refused, mostFrom: "refused" };
	return { most, mostFrom: listedMax !== undefined ? "listed" : "dev3" };
}

/** `limits` in the tokens they act at on `window`: what a chat without custom limits runs with, before pi's own settings. */
export function standardBudget(limits: HarnessContextLimits, window: number): HarnessContextBudget {
	const acting = limitsOnWindow(limits, window);
	const target = limits.target !== undefined ? Math.round(window * limits.target) : Math.round((window * Math.max(1, Math.round(Math.round(acting.soft * 100) / 2))) / 100);
	return { target, cleanup: Math.round(acting.soft * window), compact: window - reserveTokensFor(window, limits.hard, limits.atHard) + (limits.atHard ? 1 : 0), ceiling: window };
}

/** One model's context facts from the account's settings; the host and the worker both build them here. */
export function modelContext(
	setting: HarnessContextLimitsSetting | null | undefined,
	modelKey: string,
	facts: { window: number; chatgptAstra: boolean; most?: number; mostFrom?: WindowSource; pi: PiOwnCompaction },
): ModelContext {
	const limits = limitsForModel(setting, modelKey, { contextWindow: facts.window, chatgptAstra: facts.chatgptAstra });
	const saved = limitsSaved(setting, modelKey, facts.window, facts.chatgptAstra);
	return { standard: standardBudget(limits, facts.window), ...(saved ? { saved } : {}), most: facts.most ?? facts.window, mostFrom: facts.mostFrom ?? "window", pi: facts.pi };
}

/** The numbers a turn runs with. */
export interface ActingBudget extends HarnessContextBudget {
	/** Where pi really compacts: null when the account's pi settings switched automatic compaction off. */
	compactAt: number | null;
	/** Why each number that differs from the stored set does. */
	adjusted: Partial<Record<BudgetField, AdjustReason>>;
}

/** The largest compaction point the ceiling and the account's own reserve leave; at least 3, so two numbers fit under it. */
const compactMost = (ceiling: number, pi: PiOwnCompaction) => Math.max(3, ceiling - Math.max(1, answerReserve(ceiling), pi.reserve ?? 0));

/**
 * The set as it acts on one model. The ceiling never passes what the model may be given. Where the compaction point no
 * longer fits under it, every lower number is the smaller of the stored one and the model's own standard, so a cleanup
 * keeps its room. The account's pi reserve may only move compaction earlier. Whatever the limits, the result keeps
 * target < cleanup < compact < ceiling.
 */
export function budgetOnModel(budget: HarnessContextBudget, model: ModelContext): ActingBudget {
	const ceiling = Math.max(4, Math.min(budget.ceiling, model.most));
	const fits = budget.compact <= ceiling - answerReserve(ceiling);
	const pick = (field: BudgetField) => (fits ? budget[field] : Math.min(budget[field], model.standard[field]));
	const roomy = Math.min(pick("compact"), compactMost(ceiling, { off: false, reserve: null }));
	const compact = Math.max(3, Math.min(roomy, compactMost(ceiling, model.pi)));
	const wanted = pick("cleanup");
	const cleanup = wanted < compact ? Math.max(2, wanted) : Math.max(2, Math.floor(compact * 0.9));
	const aim = pick("target");
	const target = Math.max(1, aim < cleanup ? aim : Math.floor(cleanup / 2));
	const acting = { target, cleanup, compact, ceiling };
	const adjusted: Partial<Record<BudgetField, AdjustReason>> = {};
	if (ceiling !== budget.ceiling) adjusted.ceiling = model.mostFrom;
	if (compact !== budget.compact) adjusted.compact = compact < roomy ? "pi" : model.mostFrom;
	if (cleanup !== budget.cleanup) adjusted.cleanup = cleanup === wanted ? model.mostFrom : (adjusted.compact ?? model.mostFrom);
	if (target !== budget.target) adjusted.target = target === aim ? model.mostFrom : (adjusted.cleanup ?? model.mostFrom);
	return { ...acting, compactAt: model.pi.off ? null : compact, adjusted };
}

/**
 * What a chat's next turn on `model` runs with. Without a set of the user's own the account's pi settings decide
 * compaction outright, later than dev3's standard too.
 */
export function actingBudget(budget: HarnessContextBudget | null, model: ModelContext): ActingBudget {
	if (budget) return budgetOnModel(budget, model);
	const { standard, pi } = model;
	const compactAt = pi.off ? null : pi.reserve !== null ? Math.max(1, standard.ceiling - pi.reserve) : standard.compact;
	return { ...standard, compact: compactAt ?? standard.compact, compactAt, adjusted: {} };
}

/** Numbers to start editing from on a model where the user set none: what acts now, moved only where it could not be saved. */
export function startingBudget(model: ModelContext): HarnessContextBudget {
	const { target, cleanup, compact, ceiling } = budgetOnModel(actingBudget(null, model), { ...model, pi: { off: false, reserve: null } });
	return { target, cleanup, compact, ceiling };
}

/** An acting set as the limits a turn runs with, on a window of its ceiling. `hardTokens` keeps the point exact to the token. */
export function limitsOfBudget(acting: ActingBudget): HarnessContextLimits {
	const share = (tokens: number) => tokens / acting.ceiling;
	return { soft: share(acting.cleanup), hard: share(acting.compact), target: share(acting.target), atHard: true, hardTokens: acting.compact };
}

/** What the next message meets first with `tokens` already in the context; null: nothing. */
export function budgetPreview(acting: ActingBudget, tokens: number | null): "compact" | "cleanup" | null {
	if (tokens === null) return null;
	if (acting.compactAt !== null && tokens >= acting.compactAt) return "compact";
	return tokens >= acting.cleanup ? "cleanup" : null;
}
