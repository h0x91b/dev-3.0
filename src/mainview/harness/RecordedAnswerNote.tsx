import { createContext, useContext } from "react";
import type { HarnessDiscussion } from "../../shared/harness-discussions";
import { useT } from "../i18n";
import { isThread } from "./discussion-store";
import { openTopic } from "./topic-store";
import { TOUCH_TARGET } from "./touch-target";

/** The threads a Topics panel can open from here: none where there is no panel. */
export const OpenableTopics = createContext<readonly HarnessDiscussion[]>([]);

/** Under an answer the agent recorded from the user's words; `sourceTopicId` adds the way to that message. */
export function RecordedAnswerNote({ taskId, sourceTopicId, className = "" }: { taskId: string; sourceTopicId?: string; className?: string }) {
	const t = useT();
	const openable = useContext(OpenableTopics);
	const source = sourceTopicId ? openable.find((each) => isThread(each, sourceTopicId))?.id : undefined;
	return (
		<p className={`text-xs text-fg-3 ${className}`} data-testid="question-recorded">
			{t("harness.questionRecorded")}
			{source && (
				<>
					{" · "}
					<button type="button" onClick={() => openTopic(taskId, source)} className={`relative rounded-md px-1.5 py-0.5 font-medium text-accent outline-none after:absolute after:-inset-1 after:content-[''] hover:bg-accent/10 hover:text-accent-emphasis focus-visible:ring-2 focus-visible:ring-accent/60 ${TOUCH_TARGET}`} data-testid="question-source">
						{t("harness.questionShowSource")}
					</button>
				</>
			)}
		</p>
	);
}
