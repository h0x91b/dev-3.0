import { useSyncExternalStore } from "react";
import { useT } from "../i18n";
import { subscribeDecisionCounts, topicCount } from "./decision-count";
import { HarnessIcon } from "./HarnessIcon";
import { openTopicList, subscribeTopics, topicsOnScreen } from "./topic-store";
import { TOUCH_TARGET } from "./touch-target";

/** How many topics wait for the user while their tab is not on screen; 0 while it is. */
export function useTopicsWaiting(taskId: string): number {
	const shown = useSyncExternalStore(subscribeTopics, () => topicsOnScreen(taskId));
	const count = useSyncExternalStore(subscribeDecisionCounts, () => topicCount(taskId));
	return shown ? 0 : count;
}

/** The bar's chip for topics that wait out of sight: it opens the Topics tab, a hidden one in this task only. In a narrow row, a bell and the count. */
export function TopicsWaiting({ taskId, count }: { taskId: string; count: number }) {
	const t = useT();
	return (
		<button type="button" onClick={() => openTopicList(taskId)} title={t("topics.openTopics")} data-testid="topics-waiting" className={`${TOUCH_TARGET} relative flex w-fit shrink-0 items-center gap-1.5 rounded-full border border-warning/60 bg-warning/10 px-2.5 py-0.5 text-xs font-medium text-warning-strong transition-colors hover:bg-warning/15 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60`}>
			<HarnessIcon name="bell" className="size-3.5 shrink-0" />
			<span className="[@container(max-width:34rem)]:sr-only">{t.plural("topics.badge", count)}</span>
			<span aria-hidden="true" className="hidden tabular-nums [@container(max-width:34rem)]:inline">{count}</span>
		</button>
	);
}
