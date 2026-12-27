import type { HarnessQuestion } from "../../shared/harness-conversation";
import { TaskRefText } from "../components/TaskRefText";
import { useT } from "../i18n";

/** The agent's line on what waits for the answer. */
export function QuestionWaits({ question, className = "" }: { question: HarnessQuestion; className?: string }) {
	const t = useT();
	if (!question.waits) return null;
	return (
		<p className={`break-words text-xs text-fg-2 text-pretty ${className}`} data-testid="harness-question-waits">
			{t("harness.questionWaits")} <TaskRefText text={question.waits} pathLinks={false} />
		</p>
	);
}
