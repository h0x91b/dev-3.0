import { useSyncExternalStore } from "react";
import { useT } from "../i18n";
import { HARNESS_COLUMN } from "./column";
import { subscribeDecisionCounts, topicCount, unreadAnswerTopics } from "./decision-count";
import { HarnessIcon } from "./HarnessIcon";
import { openTopic, openTopicList, subscribeTopics, topicsOnScreen } from "./topic-store";
import { TOUCH_TARGET } from "./touch-target";

/** A line each above a coordinator's composer while its Topics tab is not on screen: topics waiting, unread answers.
 * `asks`: the questions show in Topics alone, so what waits is said here. */
export function TopicsWaiting({ taskId, asks }: { taskId: string; asks: boolean }) {
	const t = useT();
	const shown = useSyncExternalStore(subscribeTopics, () => topicsOnScreen(taskId));
	const count = useSyncExternalStore(subscribeDecisionCounts, () => topicCount(taskId));
	const unread = useSyncExternalStore(subscribeDecisionCounts, () => unreadAnswerTopics(taskId));
	if (shown) return null;
	return (
		<>
			{asks && count > 0 && <Line testId="topics-waiting" icon="bell" tone="text-warning-strong" text={t.plural("topics.badge", count)} action={t("topics.openTopics")} actionTestId="topics-open" onAction={() => openTopicList(taskId)} />}
			{unread.length > 0 && (
				<Line testId="topics-news" icon="message-square-text" tone="text-accent-emphasis" text={unread.length === 1 ? t("topics.oneNewAnswer") : t.plural("topics.newAnswers", unread.length)} action={t("topics.openAnswer")} actionTestId="topics-open-answer" onAction={() => openTopic(taskId, unread[0])} />
			)}
		</>
	);
}

function Line({ testId, icon, tone, text, action, actionTestId, onAction }: { testId: string; icon: "bell" | "message-square-text"; tone: string; text: string; action: string; actionTestId: string; onAction: () => void }) {
	return (
		<div className={`${HARNESS_COLUMN} flex shrink-0 flex-wrap items-center gap-x-3 gap-y-1 pt-2`} data-testid={testId} data-chat-edge="line">
			<p className={`flex min-w-0 flex-1 items-center gap-2 text-sm-plus font-semibold ${tone}`}>
				<HarnessIcon name={icon} className="size-3.5 shrink-0" />
				<span>{text}</span>
			</p>
			<button type="button" onClick={onAction} className={`min-h-8 rounded-lg px-2.5 text-xs font-medium text-accent transition-colors hover:bg-accent/10 hover:text-accent-emphasis focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-accent/60 ${TOUCH_TARGET}`} data-testid={actionTestId}>
				{action}
			</button>
		</div>
	);
}
