import { type KeyboardEvent, useEffect, useId, useRef, useState } from "react";
import type { HarnessQuestionItem, HarnessQuestionPick } from "../../shared/harness-conversation";
import { plainRefs } from "../../shared/task-refs";
import { TaskRefText } from "../components/TaskRefText";
import { useT } from "../i18n";
import { HarnessIcon } from "./HarnessIcon";
import { OptionLabel } from "./OptionText";
import { ANSWER_CONTROL, AnswerField, type QuestionCardProps, QuestionFrame, useQuestionHint } from "./QuestionFrame";
import { hasAnswer, NO_PICK, sheetChoice, usePickDraft, useQuestionActions } from "./question-answer";
import { TOUCH_TARGET } from "./touch-target";
import { UserText } from "./UserText";

const CHOICE = `flex min-h-8 max-w-full cursor-pointer items-center gap-2 rounded-lg px-2.5 py-1 text-sm transition-colors ${TOUCH_TARGET}`;

/** The user's own words on one item: a button until asked for, then the field; at once where the item has no options. */
export function ItemWords({ item, text, testId, disabled, fieldDisabled, onChange, onKeyDown }: { item: HarnessQuestionItem; text: string | undefined; testId: string; disabled: boolean; fieldDisabled?: boolean; onChange: (text: string) => void; onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void }) {
	const t = useT();
	const [asked, setAsked] = useState(false);
	// Words typed in the card's other copy show here too.
	const writing = asked || !item.options.length || text !== undefined;
	const field = useRef<HTMLTextAreaElement | null>(null);
	useEffect(() => {
		if (asked) field.current?.focus();
	}, [asked]);
	return writing ? (
		<div className="flex min-w-0 basis-full">
			<AnswerField inputRef={field} value={text ?? ""} onChange={onChange} onKeyDown={onKeyDown} label={t("harness.sheetOwnWordsLabel", { question: plainRefs(item.question) })} placeholder={t("harness.questionAnswerPlaceholder")} testId={`${testId}-words`} disabled={fieldDisabled} />
		</div>
	) : (
		<button
			type="button"
			disabled={disabled}
			onClick={() => setAsked(true)}
			className="ghost !min-h-8 !px-2.5 !py-1 text-sm max-sm:!min-h-[44px] [@media(pointer:coarse)]:!min-h-[44px]"
			data-testid={`${testId}-write`}
		>
			{t("harness.sheetOwnWords")}
		</button>
	);
}

/** One decision: its options, one or several, and the user's own words beside or instead of them. */
function SheetItem({ item, index, pick, name, disabled, onChange, onKeyDown }: { item: HarnessQuestionItem; index: number; pick: HarnessQuestionPick; name: string; disabled: boolean; onChange: (change: Partial<HarnessQuestionPick>) => void; onKeyDown: (event: KeyboardEvent<HTMLTextAreaElement>) => void }) {
	const t = useT();
	const toggle = (option: number) => {
		const chosen = pick.options.includes(option);
		if (item.multiple) onChange({ options: chosen ? pick.options.filter((each) => each !== option) : [...pick.options, option].sort((a, b) => a - b) });
		else onChange({ options: [option] });
	};
	return (
		<fieldset className="m-0 min-w-0 border-0 p-0" data-testid="harness-sheet-item" data-answered={hasAnswer(pick) || undefined}>
			<legend className="mb-1.5 flex w-full gap-2 p-0 !text-sm font-medium !normal-case !tracking-normal !text-fg">
				<span aria-hidden="true" className="w-4 shrink-0 text-end tabular-nums text-fg-3">{index + 1}</span>
				<span className="min-w-0 whitespace-pre-wrap break-words text-pretty">
					<TaskRefText text={item.question} pathLinks={false} />
					{item.multiple && " "}
					{item.multiple && <span className="text-xs font-normal text-fg-3">{t("harness.sheetMultiple")}</span>}
				</span>
			</legend>
			<div className="ms-6 flex flex-wrap items-center gap-1.5">
				{item.options.map((option, at) => {
					const chosen = pick.options.includes(at);
					return (
						<OptionLabel
							key={at}
							text={option}
							note={option === item.recommended ? t("harness.sheetRecommended") : undefined}
							className={`${CHOICE} ${chosen ? "bg-accent/[0.13] text-fg ring-1 ring-inset ring-accent/60" : "text-fg-2 ring-1 ring-inset ring-edge hover:bg-raised-hover hover:text-fg"}`}
							input={{
								type: item.multiple ? "checkbox" : "radio",
								name,
								checked: chosen,
								disabled,
								onChange: () => toggle(at),
								// A radio cannot be let go by itself: the user may want only their own words.
								onClick: () => chosen && !item.multiple && onChange({ options: [] }),
								className: "shrink-0",
								"data-testid": "harness-sheet-option",
							}}
						/>
					);
				})}
				<ItemWords item={item} text={pick.text} testId="harness-sheet" disabled={disabled} onChange={(words) => onChange({ text: words })} onKeyDown={onKeyDown} />
			</div>
		</fieldset>
	);
}

/** An open decision sheet: every item is answered here, then all of them go to the agent at once. */
export function DecisionSheetCard({ question, onAnswer, onDismiss, running = false, projectId, taskId, docked }: QuestionCardProps) {
	const t = useT();
	const id = useId();
	const items = question.items ?? [];
	const [picks, change, forget] = usePickDraft(taskId, question.id, items.length);
	const state = useQuestionActions(question.id, onAnswer, onDismiss, forget);
	const hint = useQuestionHint(question, running);
	const done = picks.filter(hasAnswer).length;
	const complete = done === items.length;
	const progressId = `${id}-progress`;
	const send = () => {
		if (complete) void state.send(sheetChoice(picks));
	};
	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing || event.key !== "Enter" || !(event.metaKey || event.ctrlKey)) return;
		event.preventDefault();
		send();
	};
	return (
		<QuestionFrame
			id={id}
			question={question}
			projectId={projectId}
			taskId={taskId}
			docked={docked}
			hint={hint}
			state={state}
			actions={
				<>
					<button type="button" disabled={state.sending || !complete} aria-describedby={progressId} onClick={send} className={ANSWER_CONTROL} data-testid="harness-sheet-send">
						{t("harness.sheetSend")}
					</button>
					<span id={progressId} aria-live="polite" className="self-center text-xs tabular-nums text-fg-2" data-testid="harness-sheet-progress">
						{t("harness.sheetProgress", { done: String(done), total: String(items.length) })}
					</span>
				</>
			}
		>
			<div className="mt-3 flex flex-col gap-3.5 pb-1">
				{items.map((item, index) => (
					<SheetItem key={index} item={item} index={index} pick={picks[index] ?? NO_PICK} name={`${id}-${index}`} disabled={state.sending} onChange={(patch) => change(index, patch)} onKeyDown={onKeyDown} />
				))}
			</div>
		</QuestionFrame>
	);
}

/** A settled sheet in the conversation: each decision with what was picked, or alone when nobody answered. */
export function SheetRecord({ items, picks }: { items: readonly HarnessQuestionItem[]; picks?: readonly HarnessQuestionPick[] }) {
	return (
		<ol className="flex flex-col gap-2" data-testid="harness-sheet-record">
			{items.map((item, index) => {
				const pick = picks?.[index];
				return (
					<li key={index} className="flex min-w-0 gap-2 text-sm-plus">
						<span aria-hidden="true" className="w-4 shrink-0 text-end tabular-nums text-fg-3">{index + 1}</span>
						<div className="min-w-0 flex-1">
							<p className="whitespace-pre-wrap break-words text-fg-2"><TaskRefText text={item.question} pathLinks={false} /></p>
							{pick && (
								<div className="mt-0.5 flex min-w-0 items-start gap-1.5 text-fg" data-testid="harness-sheet-picked">
									<HarnessIcon name="square-check" className="mt-[3px] size-3.5 shrink-0 text-accent-emphasis" />
									<div className="min-w-0 whitespace-pre-wrap break-words">
										<span className="font-semibold text-accent-emphasis"><TaskRefText text={pick.options.map((option) => item.options[option]).join(", ")} pathLinks={false} /></span>
										{pick.options.length > 0 && pick.text ? " · " : ""}
										{pick.text && <UserText text={pick.text} className="[&:not([data-has-quotes])]:inline" />}
									</div>
								</div>
							)}
						</div>
					</li>
				);
			})}
		</ol>
	);
}
