import { clampEffort, type HarnessModelOption, type HarnessThinkingLevel } from "../../shared/harness-conversation";

/** The effort a picked level becomes on another account's model: the panel says when it changed, never silently. */
export interface CarriedEffort {
	level: HarnessThinkingLevel | null;
	/** The effort the new model lacks, and the nearest one it runs instead (null: its default). */
	change: { from: HarnessThinkingLevel; to: HarnessThinkingLevel | null } | null;
}

/** Keeps the effort when the model offers it, else takes the level pi would clamp it to. */
export function carriedEffort(from: HarnessThinkingLevel | null, model: Pick<HarnessModelOption, "thinkingLevels">): CarriedEffort {
	const levels = model.thinkingLevels ?? [];
	const level = from && levels.length > 1 ? clampEffort(from, levels) : null;
	return { level, change: from && level !== from ? { from, to: level } : null };
}
