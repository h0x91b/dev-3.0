import { useContext } from "react";
import { formatTaskRefFor } from "../../shared/task-refs";
import { type HarnessAnswerBy, type HarnessQuestion } from "../../shared/harness-conversation";
import { TaskRefScopeContext, TaskRefText } from "../components/TaskRefText";
import { useLocale, useT } from "../i18n";
import { clockMinute } from "./StreamRow";
import { UserText } from "./UserText";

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
	const text = passed?.earlier ? t("harness.questionPassedEarlier", { task }) : coordinator
		? coordinator.asked ? t("harness.questionHeldAsked", { task }) : t("harness.questionHeld", { task, time: clockMinute(coordinator.until, locale)?.minute ?? "" })
		: t(passed?.why === "late" ? "harness.questionPassedLate" : passed?.why === "gone" ? "harness.questionPassedGone" : "harness.questionPassedReturned", { task });
	return <p className={LINE} data-testid="harness-question-holder"><TaskRefText text={text} pathLinks={false} /></p>;
}

/** The answer the user gave in the coordinator's chat, with all they typed there: what "Send my earlier answer" sends. */
export function EarlierAnswer({ question }: { question: HarnessQuestion }) {
	const t = useT();
	const earlier = question.passed?.earlier;
	if (!earlier) return null;
	const typed = [...(earlier.before ?? []), ...(earlier.after ?? [])];
	return (
		<div className="mt-2 rounded-lg bg-accent/[0.08] px-3 py-2 text-sm text-fg" data-testid="harness-question-earlier">
			<p className="text-xs font-semibold text-accent-emphasis">{t("harness.questionEarlier")}</p>
			{earlier.asked && <p className="mt-1 break-words text-xs text-fg-2"><TaskRefText text={earlier.asked} pathLinks={false} /></p>}
			<UserText text={earlier.answer} className="mt-1 whitespace-pre-wrap break-words" />
			{typed.length > 0 && <p className="mt-2 text-xs text-fg-2">{t("harness.questionEarlierTyped")}</p>}
			{typed.map((words, index) => <UserText key={index} text={words} className="mt-1 whitespace-pre-wrap break-words" />)}
		</div>
	);
}

/** Whose answer it was, under a question a coordinator had: never shown as the user's own when it was not. */
export function AnsweredBy({ by }: { by: HarnessAnswerBy }) {
	const t = useT();
	const reader = useContext(TaskRefScopeContext);
	const task = formatTaskRefFor(by.seq, by.projectId, reader?.projectId);
	const text = by.words === "own" ? t("harness.questionByOwn", { task, why: by.why ?? "" }) : by.words === "quoted" ? t("harness.questionByQuoted", { task, quote: by.quote ?? "" }) : t("harness.questionByAsked", { task });
	return <p className={LINE.replace("mt-1 ", "")} data-testid="harness-question-by"><TaskRefText text={text} pathLinks={false} /></p>;
}
