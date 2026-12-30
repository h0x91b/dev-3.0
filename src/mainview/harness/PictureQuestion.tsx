import { type KeyboardEvent, useId } from "react";
import type { HarnessQuestion, HarnessQuestionPick } from "../../shared/harness-conversation";
import { plainRefs } from "../../shared/task-refs";
import { hasTextRefs } from "../components/TaskRefText";
import { useT } from "../i18n";
import { openAttachmentPreview, type PreviewItem } from "./AttachmentPreview";
import { questionPictureUrl } from "./composer-images";
import { HarnessIcon } from "./HarnessIcon";
import { PictureComments, useNearScreen } from "./MessageImages";
import { OptionButton, OptionLabel } from "./OptionText";
import { ANSWER_CONTROL, AnswerField, questionHeadingId, questionHintId, type QuestionCardProps, QuestionFrame, useQuestionHint } from "./QuestionFrame";
import { usePickDraft, useQuestionActions } from "./question-answer";
import { READ_FAILED, READ_REMOVED, useAttachmentRead } from "./read-cache";
import { TOUCH_TARGET } from "./touch-target";
import { UserText } from "./UserText";

/** The picture itself as a button: none of the kit's own frame, fill or lift. */
const PICTURE_BUTTON = "!flex size-full !min-h-0 cursor-zoom-in items-center justify-center !rounded-md !border-0 !bg-transparent !p-0 !shadow-none !transform-none";

function pictureItems(projectId: string, taskId: string, questionId: string, options: readonly string[]): PreviewItem[] {
	return options.map((label, index) => ({ key: `${taskId}/question/${questionId}/${index}`, kind: "image", label: plainRefs(label), inChat: { projectId, taskId, image: { of: "question", questionId, index } }, read: () => questionPictureUrl(projectId, taskId, questionId, index) }));
}

/** A picture that fills its frame whole, never cropped: what differs may sit at an edge. `onOpen`: a press on it opens the viewer. */
function Picture({ item, className, onOpen }: { item: PreviewItem; className: string; onOpen?: (trigger: HTMLElement) => void }) {
	const t = useT();
	const [ref, near] = useNearScreen<HTMLSpanElement>();
	const [url, retry] = useAttachmentRead(item.read, item.key, near);
	const image = typeof url === "string" && <img src={url} alt={item.label} draggable={false} className="img-edge max-h-full max-w-full object-contain" data-testid="harness-picture" />;
	return (
		<span ref={ref} className={`relative flex items-center justify-center overflow-hidden rounded-md bg-base ${className}`}>
			<PictureComments item={item} />
			{image && onOpen ? (
				// The magnifier beside it is the keyboard's and screen reader's way in: one stop per picture.
				<button type="button" tabIndex={-1} aria-haspopup="dialog" aria-label={t("harness.pictureOpen", { option: item.label })} onClick={(event) => onOpen(event.currentTarget)} className={PICTURE_BUTTON} data-testid="harness-picture-view">
					{image}
				</button>
			) : (
				image
			)}
			{(url === null || url === READ_FAILED || url === READ_REMOVED) && (
				<span className="flex flex-col items-center gap-1.5 p-2 text-center text-xs text-fg-2" title={url === READ_REMOVED ? t("harness.imageRemoved") : undefined} data-testid="harness-picture-missing">
					{url === READ_REMOVED && <HarnessIcon name="file-x" className="size-4 text-fg-muted" />}
					{t(url === READ_FAILED ? "harness.readFailedPanel" : url === READ_REMOVED ? (onOpen ? "harness.imageRemoved" : "harness.imageRemovedShort") : "harness.pictureGone")}
					{url === READ_FAILED && onOpen && (
						<button type="button" onClick={retry} className={`text-xs ${TOUCH_TARGET}`}>
							{t("harness.retry")}
						</button>
					)}
				</span>
			)}
		</span>
	);
}

/** One picture per option. A picture only opens; its radio or caption picks it, and a second press takes the pick back. */
export function PictureGrid({ question, projectId, taskId, chosen, onPick, disabled, name, labelledBy, className = "", captionClass, noteClass, radioClass, testId }: { question: HarnessQuestion; projectId: string; taskId: string; chosen: number | undefined; onPick: (option: number | undefined) => void; disabled: boolean; name: string; labelledBy: string; className?: string; captionClass: string; noteClass: string; radioClass: string; testId: string }) {
	const t = useT();
	const items = pictureItems(projectId, taskId, question.id, question.options);
	return (
		<div role="radiogroup" aria-labelledby={labelledBy} className={`grid gap-2.5 [grid-template-columns:repeat(auto-fit,minmax(min(100%,13rem),1fr))] ${className}`}>
			{items.map((item, index) => {
				const picked = chosen === index;
				return (
					<div key={item.key} className={`relative flex min-w-0 flex-col gap-1.5 rounded-xl p-1.5 transition-colors ${picked ? "bg-accent/[0.13] ring-2 ring-inset ring-accent/70" : "ring-1 ring-inset ring-edge hover:bg-raised-hover"}`}>
						{/* The kit's buttons outside its card too; not on the radio, which the caller draws. */}
						<span className="dev3-ui contents">
							<Picture item={item} className="h-44 w-full" onOpen={(trigger) => openAttachmentPreview(items, index, trigger)} />
						</span>
						<OptionLabel
							text={question.options[index]}
							detail={question.consequences?.[index]}
							note={index === question.recommended ? t("topics.advised") : undefined}
							noteClassName={noteClass}
							className={`flex min-h-8 min-w-0 flex-1 cursor-pointer items-center gap-2 pe-10 ps-1 max-sm:pe-[52px] [@media(pointer:coarse)]:pe-[52px] ${captionClass} ${TOUCH_TARGET}`}
							input={{ type: "radio", name, checked: picked, disabled, onChange: () => onPick(index), onClick: () => picked && onPick(undefined), className: radioClass, "data-testid": testId }}
						/>
						<span className="dev3-ui contents">
							<button
								type="button"
								onClick={(event) => openAttachmentPreview(items, index, event.currentTarget)}
								aria-haspopup="dialog"
								aria-label={t("harness.pictureOpen", { option: item.label })}
								title={t("harness.pictureOpen", { option: item.label })}
								className="ghost !absolute bottom-1.5 end-1.5 flex size-8 items-center justify-center !p-0 max-sm:size-[44px] [@media(pointer:coarse)]:size-[44px]"
								data-testid="harness-picture-open"
							>
								<HarnessIcon name="zoom-in" className="size-4" />
							</button>
						</span>
					</div>
				);
			})}
		</div>
	);
}

/** An open question the user answers by eye: one picture per option, and Send sends. */
export function PictureQuestionCard({ question, onAnswer, onDismiss, running = false, projectId, taskId, docked }: QuestionCardProps) {
	const t = useT();
	const id = useId();
	const [[pick], change, forget] = usePickDraft(taskId, question.id, 1);
	const state = useQuestionActions(question.id, onAnswer, onDismiss, forget);
	const hint = useQuestionHint(question, running);
	const chosen = pick.options[0];
	const choice = chosen === undefined ? undefined : t("harness.pictureChoose", { option: plainRefs(question.options[chosen]) });
	const remark = pick.text?.trim() ?? "";
	const send = () => {
		if (chosen !== undefined) void state.send({ option: chosen, ...(remark ? { text: remark } : {}) });
		else if (remark) void state.send({ text: remark });
	};
	const onKeyDown = (event: KeyboardEvent<HTMLTextAreaElement>) => {
		if (event.nativeEvent.isComposing || event.key !== "Enter" || event.shiftKey || event.altKey) return;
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
					<div className="flex min-w-0 basis-full">
						<AnswerField value={pick.text ?? ""} onChange={(text) => change(0, { text })} onKeyDown={onKeyDown} label={t("harness.pictureRemarkLabel")} describedBy={hint ? questionHintId(id) : undefined} placeholder={t("harness.pictureRemark")} testId="harness-picture-remark" />
					</div>
					{/* Takes the row up to Dismiss from zero width, so a long label is cut short instead of pushing Dismiss to a new row. */}
					<div className="flex min-w-0 flex-1">
						<button type="button" disabled={state.sending || (chosen === undefined && !remark)} title={choice} onClick={send} className={`flex min-w-0 items-center ${ANSWER_CONTROL}`} data-testid="harness-picture-send">
							<span className="truncate">{choice ?? t("harness.questionSendAnswer")}</span>
						</button>
					</div>
				</>
			}
		>
			<PictureGrid question={question} projectId={projectId} taskId={taskId} chosen={chosen} onPick={(option) => change(0, { options: option === undefined ? [] : [option] })} disabled={state.sending} name={id} labelledBy={questionHeadingId(id)} className="mt-3" captionClass="text-sm text-fg" noteClass="text-xs text-role-agent" radioClass="shrink-0" testId="harness-picture-option" />
		</QuestionFrame>
	);
}

/** A settled picture question in the conversation: the same pictures, small, the chosen one marked. Each only opens full size: the answer is given. */
export function PictureRecord({ projectId, taskId, questionId, options, pick }: { projectId: string; taskId: string; questionId: string; options: readonly string[]; pick?: HarnessQuestionPick }) {
	const t = useT();
	const items = pictureItems(projectId, taskId, questionId, options);
	const chosen = pick?.options[0];
	return (
		<>
			<ul className="dev3-ui flex flex-wrap gap-2" data-testid="harness-picture-record">
				{items.map((item, index) => (
					<li key={item.key} className="grid w-40 min-w-0">
						<OptionButton
							text={options[index]}
							onClick={(event) => openAttachmentPreview(items, index, event.currentTarget)}
							aria-haspopup="dialog"
							title={t("harness.pictureOpen", { option: item.label })}
							aria-current={index === chosen ? "true" : undefined}
							contentClass="!flex w-full flex-col !items-stretch gap-1 !p-1 text-start"
							className={`ghost cursor-zoom-in ${index === chosen ? "!bg-accent/[0.13] ring-2 ring-inset ring-accent/70" : ""}`}
							data-testid={index === chosen ? "harness-picture-chosen" : "harness-picture-other"}
						>
							{(words) => (
							<>
							<Picture item={item} className="h-20 w-full" />
							<span className={`flex min-w-0 items-center gap-1 text-xs ${index === chosen ? "font-semibold text-accent-emphasis" : "font-normal text-fg-2"}`}>
								{index === chosen && <HarnessIcon name="square-check" className="size-3.5 shrink-0" />}
								<span className={`min-w-0 break-words ${hasTextRefs(options[index]) ? "" : "line-clamp-2"}`}>{words}</span>
								{index === chosen && <span className="sr-only"> ({t("harness.questionChosen")})</span>}
								<HarnessIcon name="zoom-in" className="ms-auto size-4 shrink-0 text-fg-2" />
							</span>
							</>
							)}
						</OptionButton>
					</li>
				))}
			</ul>
			{pick?.text && <UserText text={pick.text} className="whitespace-pre-wrap break-words text-sm-plus text-fg" data-testid="harness-picture-said" />}
		</>
	);
}
