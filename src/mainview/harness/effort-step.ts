import { HARNESS_THINKING_LEVELS, type HarnessComposerAccount, type HarnessComposerChoice, type HarnessModelOption, type HarnessThinkingLevel, modelOnAccount } from "../../shared/harness-conversation";

/** A model's levels lowest first, whatever order they came in. */
export function sortedLevels(levels: readonly HarnessThinkingLevel[]): HarnessThinkingLevel[] {
	return [...levels].sort((a, b) => HARNESS_THINKING_LEVELS.indexOf(a) - HARNESS_THINKING_LEVELS.indexOf(b));
}

/** The model the next turn runs: the pick as the account keys it (`modelOnAccount`, as the turn does), else the account's default; undefined when it has none. */
export function nextModelOf(choice: HarnessComposerChoice | null | undefined, models: HarnessModelOption[] | null | undefined, accounts: readonly HarnessComposerAccount[] | null | undefined): HarnessModelOption | undefined {
	if (!choice) return undefined;
	if (!choice.model) return models?.find((model) => model.isDefault);
	return models ? modelOnAccount(models, choice.model, accounts?.find((account) => account.id === choice.accountId)?.signIns) : undefined;
}

/** The account has models but none it may default to: nothing goes until the user picks one. */
export function mustPickModel(choice: HarnessComposerChoice | null | undefined, models: HarnessModelOption[] | null | undefined): boolean {
	return !!choice && !choice.model && !!models?.length && !nextModelOf(choice, models, null);
}

/**
 * One step up (`1`) or down (`-1`) from `current`, or from `fallback` (what Default runs as) when there is no pick the
 * model has. Undefined when there is nothing to step: no levels, or already at that end; it never wraps.
 */
export function stepEffort(
	levels: readonly HarnessThinkingLevel[],
	current: HarnessThinkingLevel | null,
	fallback: HarnessThinkingLevel | null,
	direction: 1 | -1,
): HarnessThinkingLevel | undefined {
	const steps = sortedLevels(levels);
	const base = current && steps.includes(current) ? current : fallback;
	if (!base || !steps.includes(base)) return undefined;
	const at = steps.indexOf(base);
	const to = Math.min(steps.length - 1, Math.max(0, at + direction));
	return to === at ? undefined : steps[to];
}
