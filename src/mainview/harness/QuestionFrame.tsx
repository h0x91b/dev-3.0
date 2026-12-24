import { type KeyboardEvent, type ReactNode, type Ref, useImperativeHandle, useLayoutEffect, useRef } from "react";
import type { HarnessQuestion } from "../../shared/harness-conversation";
import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { TaskRefScopeContext, TaskRefText } from "../components/TaskRefText";
import { useLocale, useT } from "../i18n";
import { CHAT_SEARCH_ATTR } from "./chat-search-highlight";
import { DecisionIcon, DOCKED_ACTIONS, DOCKED_CARD, DOCKED_EYEBROW, questionDecision } from "./DecisionDock";
import type { HarnessAnswerChoice, useQuestionActions } from "./question-answer";
import { clockMinute } from "./StreamRow";
import { TOUCH_TARGET } from "./touch-target";

export interface QuestionCardProps {
	question: HarnessQuestion;
	/** True once it went: false when the question no longer waits, and the draft stays. */
	onAnswer: (questionId: string, choice: HarnessAnswerChoice) => Promise<boolean>;
	/** Closes the question unanswered; true once it went, false when it no longer waits. */
	onDismiss?: (questionId: string) => Promise<boolean>;
	/** A turn runs: the agent works on, or waits for this answer (`question.waitUntil`). */
	running?: boolean;
	projectId: string;
	taskId: string;
	/** Shown in the decision dock: amber frame, its kind named, its answers pinned. */
	docked?: boolean;
}

export const ANSWER_CONTROL = `min-h-9 text-sm ${TOUCH_TARGET}`;
const ANSWER_FIELD_MAX_PX = 128;

export const questionHeadingId = (question: HarnessQuestion): string => `harness-question-${question.toolCallId}`;
export const questionHintId = (question: HarnessQuestion): string => `${questionHeadingId(question)}-wait`;

/** What answering now means for the agent: it waits until a time, went on already, or works meanwhile. */
export function useQuestionHint(question: HarnessQuestion, running: boolean): string | null {
	const t = useT();
	const [locale] = useLocale();
	const until = running && question.waitUntil ? clockMinute(question.waitUntil, locale) : null;
	if (until) return t("harness.questionWaitsUntil", { time: until.minute });
	if (question.timedOut) return t("harness.questionTimedOut");
	return running ? t("harness.questionAgentWorks") : null;
}

/** One line that grows with the text: the kit's tall textarea would push the question out of the docked card. */
export function AnswerField({ value, onChange, onKeyDown, label, describedBy, placeholder, testId, inputRef }: { value: string; onChange: (value: string) => void; onKeyDown?: (event: KeyboardEvent<HTMLTextAreaElement>) => void; label: string; describedBy?: string; placeholder: string; testId: string; inputRef?: Ref<HTMLTextAreaElement | null> }) {
	const field = useRef<HTMLTextAreaElement>(null);
	useImperativeHandle<HTMLTextAreaElement | null, HTMLTextAreaElement | null>(inputRef, () => field.current, []);
	useLayoutEffect(() => {
		const node = field.current;
		if (!node) return;
		node.style.height = "auto";
		// Behind another tab nothing has a size yet; a height read there would leave the field squashed once in front.
		if (node.scrollHeight) node.style.height = `${Math.min(node.scrollHeight + node.offsetHeight - node.clientHeight, ANSWER_FIELD_MAX_PX)}px`;
	}, [value]);
	return (
		<textarea
			ref={field}
			rows={1}
			value={value}
			onChange={(event) => onChange(event.target.value)}
			onKeyDown={onKeyDown}
			aria-label={label}
			aria-describedby={describedBy}
			placeholder={placeholder}
			className="!max-h-32 !min-h-0 min-w-0 flex-1 !resize-none"
			data-testid={testId}
		/>
	);
}

/** What every open question's card shares: its kind, the question, the actions pinned in the dock, Dismiss and the hint. */
export function QuestionFrame({ question, projectId, taskId, docked = false, hint, actions, state, children }: Pick<QuestionCardProps, "question" | "projectId" | "taskId" | "docked"> & { hint: string | null; actions: ReactNode; state: ReturnType<typeof useQuestionActions>; children?: ReactNode }) {
	const t = useT();
	const headingId = questionHeadingId(question);
	const { sending, error, dismiss } = state;
	const failure = error && (
		<p role="alert" className="mt-2 text-xs text-danger">
			{error}
		</p>
	);
	return (
		// Every text on the card, its options included, resolves its references as this task's.
		<TaskRefScopeContext.Provider value={{ projectId, taskId: harnessOwnerTaskId(taskId) }}>
		<section className={`dev3-ui card ${docked ? DOCKED_CARD : ""}`} aria-labelledby={headingId} {...{ [CHAT_SEARCH_ATTR]: "" }} data-testid="harness-question" data-question-id={question.id}>
			<h4 id={headingId} className={docked ? `flex items-center gap-1.5 ${DOCKED_EYEBROW}` : "text-xs font-semibold text-fg-3"}>
				{docked && <DecisionIcon decisionKey={questionDecision(question.id)} />}
				{t("harness.questionHeading")}
			</h4>
			<p className="mt-1 whitespace-pre-wrap break-words text-sm text-fg text-pretty">
				<TaskRefText text={question.question} pathLinks={false} />
			</p>
			{children}
			{/* Docked, a failure shows above the pinned answers, so nothing sits under them. */}
			{docked && failure}
			<div role="group" aria-labelledby={headingId} className={`flex flex-wrap gap-2 ${docked ? DOCKED_ACTIONS : "mt-2.5"}`}>
				{actions}
				{dismiss && (
					<button type="button" disabled={sending} title={t("harness.questionDismissHint")} onClick={() => void dismiss()} className={`ghost ms-auto ${ANSWER_CONTROL}`} data-testid="harness-question-dismiss">
						{t("harness.questionDismiss")}
					</button>
				)}
				{hint && (
					<p id={questionHintId(question)} className="basis-full text-xs text-fg-3 text-pretty" data-testid="harness-question-wait">
						{hint}
					</p>
				)}
			</div>
			{!docked && failure}
		</section>
		</TaskRefScopeContext.Provider>
	);
}
