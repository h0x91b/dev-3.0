import type { HarnessThinkingLevel } from "../../shared/harness-conversation";
import type { TranslationKey } from "../i18n";

/** How the chip and the Launch dialog name a pi thinking level; `null` is the account's own default. */
const EFFORT_LABEL: Record<HarnessThinkingLevel, TranslationKey> = {
	off: "harness.effortOff",
	minimal: "harness.effortMinimal",
	low: "harness.effortLow",
	medium: "harness.effortMedium",
	high: "harness.effortHigh",
	xhigh: "harness.effortXhigh",
	max: "harness.effortMax",
};

export function effortLabelKey(level: HarnessThinkingLevel | null): TranslationKey {
	return level ? EFFORT_LABEL[level] : "harness.effortDefault";
}
