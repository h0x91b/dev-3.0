import { useContext } from "react";
import { formatTaskRefFor } from "../../shared/task-refs";
import { type HarnessAnswerBy, type HarnessQuestion } from "../../shared/harness-conversation";
import { TaskRefScopeContext, TaskRefText } from "../components/TaskRefText";
import { useLocale, useT } from "../i18n";
import { clockMinute } from "./StreamRow";

const LINE = "mt-1 break-words text-xs text-fg-2 text-pretty";

/** Who answers this question first, or why it came to the user after all. */
export function QuestionHolder({ question }: { question: HarnessQuestion }) {
	const t = useT();
	const [locale] = useLocale();
	const reader = useContext(TaskRefScopeContext);
	const { coordinator, passed } = question;
	if (!coordinator && !passed) return null;
	const from = coordinator ?? passed;
	const task = from ? formatTaskRefFor(from.seq, from.projectId, reader?.projectId) : "";
	const text = coordinator
		? coordinator.asked ? t("harness.questionHeldAsked", { task }) : t("harness.questionHeld", { task, time: clockMinute(coordinator.until, locale)?.minute ?? "" })
		: t(passed?.why === "late" ? "harness.questionPassedLate" : passed?.why === "gone" ? "harness.questionPassedGone" : "harness.questionPassedReturned", { task });
	return <p className={LINE} data-testid="harness-question-holder"><TaskRefText text={text} pathLinks={false} /></p>;
}

/** Whose answer it was, under a question a coordinator had: never shown as the user's own when it was not. */
export function AnsweredBy({ by }: { by: HarnessAnswerBy }) {
	const t = useT();
	const reader = useContext(TaskRefScopeContext);
	const task = formatTaskRefFor(by.seq, by.projectId, reader?.projectId);
	const text = by.words === "own" ? t("harness.questionByOwn", { task, why: by.why ?? "" }) : by.words === "quoted" ? t("harness.questionByQuoted", { task, quote: by.quote ?? "" }) : t("harness.questionByAsked", { task });
	return <p className={LINE.replace("mt-1 ", "")} data-testid="harness-question-by"><TaskRefText text={text} pathLinks={false} /></p>;
}
