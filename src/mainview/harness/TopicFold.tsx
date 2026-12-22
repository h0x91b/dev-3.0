import type { ReactNode } from "react";
import type { HarnessTopicFold } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { ContextMarker } from "./ContextMarker";
import { StreamRow } from "./StreamRow";

/**
 * A finished topic the agent folded into one summary in its own context: one quiet marker, then the messages the
 * history keeps, joined by a rule beside them. `fold` is missing when the page starts past the topic's first message.
 */
export function TopicFoldGroup({ fold, children }: { fold?: HarnessTopicFold; children: ReactNode }) {
	const t = useT();
	const sections = fold
		? [
				[t("harness.topicDone"), fold.done],
				[t("harness.topicDecided"), fold.decided],
				[t("harness.topicOpen"), fold.open],
			]
				.filter(([, text]) => text.trim() !== "")
				.map(([label, text]) => `${label}: ${text}`)
		: [];
	if (fold && fold.kept > 0) sections.push(t.plural("harness.topicKept", fold.kept));
	return (
		// The stream's one rail runs dashed through the topic (timeline.css): no second rule beside it.
		<section aria-label={t("harness.topicLabel")} className="harness-topic flex flex-col gap-3" data-testid="harness-topic">
			<StreamRow>
				<ContextMarker
					label={fold ? t.plural("harness.topicFolded", fold.messages) : t("harness.topicFoldedPartly")}
					detail={sections.length > 0 ? sections.join("\n\n") : undefined}
					testId="harness-topic-marker"
				/>
			</StreamRow>
			<div className="flex flex-col gap-5">
				{children}
			</div>
		</section>
	);
}
