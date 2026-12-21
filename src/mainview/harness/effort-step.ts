import { HARNESS_THINKING_LEVELS, type HarnessComposerChoice, type HarnessModelOption, type HarnessThinkingLevel } from "../../shared/harness-conversation";

/** A model's levels lowest first, whatever order they came in. */
export function sortedLevels(levels: readonly HarnessThinkingLevel[]): HarnessThinkingLevel[] {
	return [...levels].sort((a, b) => HARNESS_THINKING_LEVELS.indexOf(a) - HARNESS_THINKING_LEVELS.indexOf(b));
}

/** The model the next turn runs: the pick, else the launch default, which `listHarnessModels` puts first. */
export function nextModelOf(choice: HarnessComposerChoice | null | undefined, models: HarnessModelOption[] | null | undefined): HarnessModelOption | undefined {
	if (!choice) return undefined;
	if (!choice.model) return models?.[0];
	const { provider, id } = choice.model;
	return models?.find((model) => model.provider === provider && model.id === id);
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
