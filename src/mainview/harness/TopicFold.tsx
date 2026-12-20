import type { ReactNode } from "react";
import type { HarnessTopicFold } from "../../shared/harness-conversation";
import { useT } from "../i18n";
import { ContextMarker } from "./ContextMarker";
import { StreamRow } from "./StreamRow";

// Literal classes: the rule sits halfway into the gap between StreamRow's gutter and its content, at both widths.
const RULE = "pointer-events-none absolute inset-y-0 left-[1.5rem] w-px bg-edge [@container(min-width:40rem)]:left-[4.125rem]";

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
		<section aria-label={t("harness.topicLabel")} className="flex flex-col gap-3" data-testid="harness-topic">
			<StreamRow>
				<ContextMarker
					label={fold ? t.plural("harness.topicFolded", fold.messages) : t("harness.topicFoldedPartly")}
					detail={sections.length > 0 ? sections.join("\n\n") : undefined}
					testId="harness-topic-marker"
				/>
			</StreamRow>
			<div className="relative flex flex-col gap-5">
				<span aria-hidden="true" className={RULE} />
				{children}
			</div>
		</section>
	);
}
