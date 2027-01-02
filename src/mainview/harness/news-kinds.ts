import type { HarnessNewsEntry } from "../../shared/harness-news-quote";
import type { TranslationKey } from "../i18n";
import type { HarnessIconName } from "./HarnessIcon";

/** How each kind of news is called and marked, in the list and in a quote of it. */
export const NEWS_KINDS: Record<HarnessNewsEntry["kind"], { label: TranslationKey; icon: HarnessIconName }> = {
	bad: { label: "away.kindBad", icon: "triangle-alert" },
	wrong: { label: "away.kindWrong", icon: "undo-2" },
	plan: { label: "away.kindPlan", icon: "corner-up-right" },
	notice: { label: "away.kindNotice", icon: "eye" },
	answer: { label: "away.kindAnswer", icon: "message-square-text" },
};
