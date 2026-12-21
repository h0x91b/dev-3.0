import { clampEffort, type HarnessComposerChoice, type HarnessModelOption, type HarnessModelRef, type HarnessThinkingLevel } from "../../shared/harness-conversation";

/** What moving to another account stores, and what it had to change on the way: the panel says so, never silently. */
export interface AccountSwitchPlan {
	model: HarnessModelRef | null;
	level: HarnessThinkingLevel | null;
	/** The picked model the new account does not list: the conversation goes to that account's default instead. */
	droppedModel: HarnessModelRef | null;
	/** The model the next turn runs there, when the list names one. */
	runs: HarnessModelOption | null;
	/** The effort the new model lacks, and the nearest one it runs instead (null: its default). */
	effort: { from: HarnessThinkingLevel; to: HarnessThinkingLevel | null } | null;
}

const same = (a: HarnessModelRef, b: HarnessModelRef) => a.provider === b.provider && a.id === b.id;

/**
 * Keeps the model when the new account lists it, else takes that account's default (the head of its list, as a turn
 * would); keeps the effort when that model offers it, else the level pi would clamp it to.
 */
export function planAccountSwitch(current: Pick<HarnessComposerChoice, "model" | "thinkingLevel"> | null, models: readonly HarnessModelOption[]): AccountSwitchPlan {
	const wanted = current?.model ?? null;
	const kept = wanted && models.some((option) => same(option, wanted)) ? wanted : null;
	const runs = (kept ? models.find((option) => same(option, kept)) : models[0]) ?? null;
	const from = current?.thinkingLevel ?? null;
	const levels = runs?.thinkingLevels ?? [];
	const level = from && levels.length > 1 ? clampEffort(from, levels) : from && !runs ? from : null;
	return {
		model: kept,
		level,
		droppedModel: wanted && !kept ? wanted : null,
		runs,
		effort: from && level !== from ? { from, to: level } : null,
	};
}
