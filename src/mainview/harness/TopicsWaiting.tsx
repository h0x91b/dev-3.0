import { useSyncExternalStore } from "react";
import { useT } from "../i18n";
import { HARNESS_COLUMN } from "./column";
import { subscribeDecisionCounts, topicCount } from "./decision-count";
import { HarnessIcon } from "./HarnessIcon";
import { openTopicList, subscribeTopics, topicsOnScreen } from "./topic-store";
import { TOUCH_TARGET } from "./touch-target";

/** One line above a coordinator's composer while topics wait for the user in a Topics tab that is not on screen. */
export function TopicsWaiting({ taskId }: { taskId: string }) {
	const t = useT();
	const shown = useSyncExternalStore(subscribeTopics, () => topicsOnScreen(taskId));
	const count = useSyncExternalStore(subscribeDecisionCounts, () => topicCount(taskId));
	if (count === 0 || shown) return null;
	return (
		<div className={`${HARNESS_COLUMN} flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 pt-2`} data-testid="topics-waiting" data-chat-edge="line">
			<p className="flex min-w-0 flex-1 items-center gap-2 text-sm-plus font-semibold text-warning-strong">
				<HarnessIcon name="bell" className="size-3.5 shrink-0" />
				<span>{t.plural("topics.badge", count)}</span>
			</p>
			<button type="button" onClick={() => openTopicList(taskId)} className={`min-h-8 rounded-lg px-2.5 text-xs font-medium text-accent transition-colors hover:bg-accent/10 hover:text-accent-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${TOUCH_TARGET}`} data-testid="topics-open">
				{t("topics.openTopics")}
			</button>
		</div>
	);
}
