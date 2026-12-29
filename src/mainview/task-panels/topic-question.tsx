import { useId } from "react";
import type { HarnessQuestion, HarnessQuestionItem, HarnessQuestionPick } from "../../shared/harness-conversation";
import PriorityBadge from "../components/PriorityBadge";
import { TaskRefText } from "../components/TaskRefText";
import { ItemWords } from "../harness/DecisionSheet";
import { OptionLabel } from "../harness/OptionText";
import { PictureGrid } from "../harness/PictureQuestion";
import { AnswerField, submitOn, useQuestionHint } from "../harness/QuestionFrame";
import { QuestionWaits } from "../harness/QuestionWaits";
import { answerKey, answerWords, hasAnswer, NO_PICK, usePickDraft } from "../harness/question-answer";
import { TOUCH_TARGET } from "../harness/touch-target";
import { useT } from "../i18n";

export const QUOTE = "whitespace-pre-wrap border-s-[3px] border-role-agent py-1 ps-3 font-mono text-chat [overflow-wrap:anywhere]";
/** A row of the kit around an answer field, the same for a question and the reply: one line is never lower than Send with its margins, at any zoom or text size. */
export const ANSWER_ROW = "dev3-ui flex [&_textarea]:placeholder:text-fg-3 [&_textarea]:!min-h-[max(2.5rem,44px)] sm:[@media(pointer:fine)]:[&_textarea]:!min-h-10 sm:[@media(pointer:fine)]:[&_textarea]:!py-[0.4375rem]";
// Drawn here: with no color-scheme set, a native control is a white box in the dark theme.
const CONTROL = "size-4 shrink-0 appearance-none border border-fg-3 bg-transparent transition-colors";
const RADIO = `${CONTROL} rounded-full checked:border-[5px] checked:border-accent`;
const CHECKBOX = `${CONTROL} grid place-items-center rounded checked:border-accent checked:bg-accent-fill checked:after:h-[5px] checked:after:w-[9px] checked:after:-translate-y-px checked:after:-rotate-45 checked:after:border-b-2 checked:after:border-l-2 checked:after:border-white checked:after:content-['']`;
const ADVISED = "ms-auto text-sm-plus text-role-agent";

/** The options of a question, or of one decision of a sheet, as a bordered list of rows. */
function OptionList({ label, options, details, advised, picked, multiple, name, disabled, onPick }: { label: string; options: readonly string[]; details?: readonly string[]; advised?: number; picked: readonly number[]; multiple?: boolean; name: string; disabled: boolean; onPick: (picked: number[]) => void }) {
	const t = useT();
	return (
		<fieldset disabled={disabled} className="m-0 min-w-0 divide-y divide-edge overflow-hidden rounded-[10px] border border-edge p-0">
			<legend className="sr-only">{label}</legend>
			{options.map((option, at) => {
				const chosen = picked.includes(at);
				return (
					<OptionLabel
						key={at}
						text={option}
						detail={details?.[at]}
						note={at === advised ? t("topics.advised") : undefined}
						noteClassName={ADVISED}
						className={`flex min-h-9 cursor-pointer items-center gap-2.5 px-3 py-1.5 font-mono text-chat transition-colors has-[:focus-visible]:ring-2 has-[:focus-visible]:ring-inset has-[:focus-visible]:ring-accent ${chosen ? "bg-accent/10" : at === advised ? "bg-role-agent/[0.08]" : "hover:bg-raised-hover"} ${TOUCH_TARGET}`}
						input={{
							type: multiple ? "checkbox" : "radio",
							name,
							checked: chosen,
							onChange: () => onPick(!multiple ? [at] : chosen ? picked.filter((each) => each !== at) : [...picked, at].sort((a, b) => a - b)),
							// A radio cannot be let go by itself: a second click takes the pick back.
							onClick: () => chosen && !multiple && onPick([]),
							className: multiple ? CHECKBOX : RADIO,
							"data-testid": "topic-option",
						}}
					/>
				);
			})}
		</fieldset>
	);
}

/** One decision of a sheet: its options and the user's own words beside or instead of them. */
function SheetItem({ item, index, pick, name, disabled, onChange, onSubmit }: { item: HarnessQuestionItem; index: number; pick: HarnessQuestionPick; name: string; disabled: boolean; onChange: (change: Partial<HarnessQuestionPick>) => void; onSubmit: () => void }) {
	const t = useT();
	return (
		<div className="flex flex-col gap-1.5">
			<p className="flex gap-2 font-mono text-chat [overflow-wrap:anywhere]">
				<span aria-hidden="true" className="shrink-0 tabular-nums text-fg-3">{index + 1}</span>
				<span className="min-w-0 whitespace-pre-wrap">
					<TaskRefText text={item.question} pathLinks={false} />
					{item.multiple && <span className="text-fg-3"> {t("harness.sheetMultiple")}</span>}
				</span>
			</p>
			{item.options.length > 0 && (
				<OptionList label={item.question} options={item.options} advised={item.recommended === undefined ? undefined : item.options.indexOf(item.recommended)} picked={pick.options} multiple={item.multiple} name={name} disabled={disabled} onPick={(options) => onChange({ options })} />
			)}
			{/* The kit's button and field, as on the card above the composer. */}
			<div className={ANSWER_ROW}>
				<ItemWords item={item} text={pick.text} testId="topic-sheet" disabled={disabled} fieldDisabled={disabled} onChange={(words) => onChange({ text: words })} onKeyDown={submitOn(onSubmit)} />
			</div>
		</div>
	);
}

/** A decision sheet's items, in the draft it shares with the card above the composer. The topic's reply sends it. */
function Sheet({ question, taskId, countId, disabled, onSubmit }: { question: HarnessQuestion; taskId: string; countId: string; disabled: boolean; onSubmit: () => void }) {
	const t = useT();
	const id = useId();
	const items = question.items ?? [];
	const [picks, change] = usePickDraft(taskId, question.id, items.length);
	return (
		<div className="flex flex-col gap-4">
			{items.map((item, index) => (
				<SheetItem key={index} item={item} index={index} pick={picks[index] ?? NO_PICK} name={`${id}-${index}`} disabled={disabled} onChange={(patch) => change(index, patch)} onSubmit={onSubmit} />
			))}
			<p id={countId} aria-live="polite" className="tabular-nums text-fg-3" data-testid="topic-sheet-progress">
				{t("harness.sheetProgress", { done: String(picks.filter(hasAnswer).length), total: String(items.length) })}
			</p>
		</div>
	);
}

/** Words typed for a question on the card above the composer and not sent yet, editable here: nothing goes unseen. */
function DraftField({ value, label, placeholder, testId, disabled, onChange, onSubmit }: { value: string; label: string; placeholder: string; testId: string; disabled: boolean; onChange: (value: string) => void; onSubmit: () => void }) {
	return (
		<div className={ANSWER_ROW}>
			<AnswerField value={value} onChange={onChange} onKeyDown={submitOn(onSubmit)} label={label} placeholder={placeholder} testId={testId} disabled={disabled} />
		</div>
	);
}

/** A picture question, in the draft it shares with the card above the composer: a remark made there shows here. */
function Pictures({ question, projectId, taskId, labelledBy, disabled, onSubmit }: { question: HarnessQuestion; projectId: string; taskId: string; labelledBy: string; disabled: boolean; onSubmit: () => void }) {
	const t = useT();
	const [[pick], change] = usePickDraft(taskId, question.id, 1);
	return (
		<>
			<PictureGrid question={question} projectId={projectId} taskId={taskId} chosen={pick.options[0]} onPick={(option) => change(0, { options: option === undefined ? [] : [option] })} disabled={disabled} name={`topic-${question.id}`} labelledBy={labelledBy} captionClass="font-mono text-chat" noteClass={ADVISED} radioClass={RADIO} testId="topic-option" />
			{pick.text !== undefined && <DraftField value={pick.text} onChange={(text) => change(0, { text })} onSubmit={onSubmit} label={t("harness.pictureRemarkLabel")} placeholder={t("harness.pictureRemark")} testId="topic-picture-remark" disabled={disabled} />}
		</>
	);
}

/** An open question of a topic, of any kind. It has no Send: the card's one reply takes it. */
export function OpenQuestion({ question, countId, picked, onPick, onSubmit, writable, sending, running, projectId, taskId }: { question: HarnessQuestion; /** The element id a sheet's count takes, for what it describes. */ countId: string; picked: number | undefined; onPick: (option: number | undefined) => void; onSubmit: () => void; writable: boolean; /** The reply's batch is built: a pick changed now would be lost. */ sending: boolean; running: boolean; projectId: string; taskId: string }) {
	const t = useT();
	const id = useId();
	const hint = useQuestionHint(question, running);
	const disabled = !writable || sending;
	// An erased draft stays as "", so the field does not leave from under the caret. The card redraws as it changes.
	const wordsKey = answerKey(taskId, question.id);
	const words = question.items || question.pictures ? undefined : answerWords.get(wordsKey)?.text;
	return (
		<>
			<div className="flex items-start gap-2">
				<span className="flex h-7 items-center"><PriorityBadge priority={question.priority} /></span>
				<p id={id} className={`min-w-0 flex-1 ${QUOTE}`}><TaskRefText text={question.question} pathLinks={false} /></p>
			</div>
			<QuestionWaits question={question} />
			{question.items ? (
				<Sheet question={question} taskId={taskId} countId={countId} disabled={disabled} onSubmit={onSubmit} />
			) : question.pictures ? (
				<Pictures question={question} projectId={projectId} taskId={taskId} labelledBy={id} disabled={disabled} onSubmit={onSubmit} />
			) : (
				question.options.length > 0 && <OptionList label={question.question} options={question.options} details={question.consequences} advised={question.recommended} picked={picked === undefined ? [] : [picked]} name={`topic-${question.id}`} disabled={disabled} onPick={([at]) => onPick(at)} />
			)}
			{words !== undefined && <DraftField value={words} onChange={(text) => answerWords.set(wordsKey, { text })} onSubmit={onSubmit} label={t("harness.questionAnswerLabel")} placeholder={t("harness.questionAnswerPlaceholder")} testId="topic-question-words" disabled={disabled} />}
			{hint && <p className="text-fg-3" data-testid="topic-wait">{hint}</p>}
		</>
	);
}
