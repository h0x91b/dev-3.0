import { type ReactNode, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { ReviewComment } from "../../shared/review";
import { HarnessIcon } from "../harness/HarnessIcon";
import { SendInField } from "../harness/SendInField";
import { useContainerWidth } from "../hooks/useContainerWidth";
import { useT } from "../i18n";
import { useCommentText } from "./review-drafts";

const ICON = "'JetBrainsMono Nerd Font Mono'";
/** The reply field grows with its text up to this, then scrolls inside. */
const REPLY_FIELD_MAX_PX = 200;

export interface ReviewThreadViewProps {
	comments: ReviewComment[];
	/** The thread's anchor, worded for the surface; printed once above the bubbles. */
	label: string;
	/** What the thread is about, under the label: a quoted selection on a surface with no line to point at. */
	context?: ReactNode;
	registerCommentRef: (commentId: string, element: HTMLDivElement | null) => void;
	editingCommentId: string | null;
	onStartEdit: (commentId: string) => void;
	onCancelEdit: () => void;
	/** Resolves to whether the task record took it. */
	onSaveEdit: (commentId: string, body: string) => Promise<boolean> | undefined;
	onDeleteComment: (commentId: string) => void;
	onSendComment: (commentId: string) => void;
	/** Clears the resolved mark the agent set; replaces `Send` on a resolved bubble so the budget stays at three. */
	onReopenComment?: (commentId: string) => void;
	sendingCommentIds: Record<string, boolean>;
	/** Answers the agent in the thread; resolves to whether it was sent, so the draft survives a failure. */
	onReplyComment?: (commentId: string, body: string) => Promise<boolean>;
	/** For a narrow column: full-width text, with status and icon actions in one row under it. */
	compactActions?: boolean;
}

// Grows for a two-line label; `min-h-7` alone would beat the 24px touch floor in index.css.
const SECONDARY_BUTTON = "dev3-inline-comment__button dev3-inline-comment__button--secondary inline-flex min-h-7 [@media(pointer:coarse)]:min-h-[max(1.75rem,24px)] items-center gap-1.5 rounded-md border px-2 py-1 text-micro font-semibold transition-colors";
// No border, fill or left padding: the check mark lines up with the comment text.
const PLAIN_SENT_BUTTON = "inline-flex h-7 items-center gap-1.5 rounded-md pr-2 text-micro font-semibold text-success-strong transition-colors enabled:hover:text-fg disabled:cursor-not-allowed disabled:text-fg-muted";
// Tailwind 3 scales through `transform`; the `after:` box widens the hit area.
const ICON_BUTTON = "relative grid size-7 place-items-center rounded-md text-fg-3 transition-[background-color,color,transform] duration-150 motion-safe:active:scale-[0.96] after:absolute after:-inset-x-0.5 after:-inset-y-1.5 [@media(pointer:coarse)]:after:-inset-y-2";

/**
 * One review thread — the bubbles under a diff line or beside an artifact pin —
 * with the agent's replies and the resolved state. Per-bubble actions stay at
 * three (Edit · Delete · Send, or Reopen once resolved), see the UX bible §5.3.
 */
export function ReviewThreadView({
	comments,
	label,
	context,
	registerCommentRef,
	editingCommentId,
	onStartEdit,
	onCancelEdit,
	onSaveEdit,
	onDeleteComment,
	onSendComment,
	onReopenComment,
	sendingCommentIds,
	onReplyComment,
	compactActions,
}: ReviewThreadViewProps) {
	const t = useT();

	return (
		<div
			className="dev3-inline-comment dev3-inline-comment--thread border-t border-edge bg-base/75 px-4 py-3 space-y-2"
			data-testid="inline-comment-thread"
		>
			<div className="dev3-inline-comment__meta text-micro font-semibold uppercase tracking-[0.08em] text-fg-muted">
				{label}
			</div>
			{context}
			{comments.map((comment) => {
				const resolved = Boolean(comment.resolvedAt);
				const statusButton = resolved ? (
					<button
						type="button"
						onClick={() => onReopenComment?.(comment.id)}
						disabled={!onReopenComment}
						data-testid="inline-comment-reopen"
						aria-label={t("infoPanel.diffReviewReopen")}
						className={`${SECONDARY_BUTTON} border-success/40 bg-success/10 text-success hover:bg-success/15 disabled:cursor-default`}
					>
						<span aria-hidden="true" className="text-sm-plus leading-none" style={{ fontFamily: ICON }}>{""}</span>
						<span>{t("infoPanel.diffReviewResolved")}</span>
					</button>
				) : (
					<button
						type="button"
						onClick={() => onSendComment(comment.id)}
						disabled={sendingCommentIds[comment.id]}
						data-testid="inline-comment-send"
						aria-label={t("infoPanel.diffReviewSendComment")}
						className={compactActions && comment.sentAt ? PLAIN_SENT_BUTTON : `${SECONDARY_BUTTON} ${
							comment.sentAt
								? "border-success/40 bg-success/10 text-success"
								: "secondary-lift border-edge bg-base text-fg-2 hover:bg-elevated-hover disabled:cursor-not-allowed disabled:text-fg-muted"
						}`}
					>
						{compactActions && comment.sentAt && !sendingCommentIds[comment.id] && (
							<span aria-hidden="true" className="text-sm-plus leading-none" style={{ fontFamily: ICON }}>{""}</span>
						)}
						<span>
							{sendingCommentIds[comment.id]
								? t("infoPanel.diffReviewSendCommentSending")
								: comment.sentAt
									? t("infoPanel.diffReviewSendCommentSent")
									: t("infoPanel.diffReviewSendComment")}
						</span>
					</button>
				);
				return (
					<div
						key={comment.id}
						ref={(element) => registerCommentRef(comment.id, element)}
						data-inline-comment-id={comment.id}
						data-resolved={resolved ? "true" : undefined}
						className={`dev3-inline-comment__bubble scroll-mt-24 rounded-lg border px-3 py-2 ${resolved ? "border-success/40 bg-success/5" : "border-edge bg-raised"}`}
					>
						<EditableBody
							comment={comment}
							editing={editingCommentId === comment.id}
							onCancel={onCancelEdit}
							onSave={(body) => onSaveEdit(comment.id, body)}
						>
							<div className="space-y-2">
								{compactActions ? (
									<>
										<div className="text-sm text-fg whitespace-pre-wrap break-words">{comment.body}</div>
										<div className="flex flex-wrap items-center gap-2">
											{statusButton}
											<div className="ml-auto flex shrink-0 gap-1">
												<button
													type="button"
													onClick={() => onStartEdit(comment.id)}
													aria-label={t("infoPanel.diffReviewEdit")}
													title={t("infoPanel.diffReviewEdit")}
													className={`${ICON_BUTTON} hover:bg-fg/10 hover:text-fg`}
												>
													<HarnessIcon name="square-pen" className="size-4" />
												</button>
												<button
													type="button"
													onClick={() => onDeleteComment(comment.id)}
													aria-label={t("infoPanel.diffReviewDelete")}
													title={t("infoPanel.diffReviewDelete")}
													className={`${ICON_BUTTON} hover:bg-danger/10 hover:text-danger`}
												>
													<HarnessIcon name="trash-2" className="size-4" />
												</button>
											</div>
										</div>
									</>
								) : (
									// Wraps: in a narrow panel the action row drops under the text instead of squeezing it to one letter per line.
									<div className="flex flex-wrap items-start justify-between gap-x-3 gap-y-2">
										{/* min-w-0, not a floor: a 160px floor clipped the text in a phone-width aside. */}
										<div className="min-w-0 flex-1 basis-40 text-sm text-fg whitespace-pre-wrap break-words">
											{comment.body}
										</div>
										<div className="ml-auto flex flex-wrap items-center justify-end gap-1">
											{statusButton}
											<button
												type="button"
												onClick={() => onStartEdit(comment.id)}
												aria-label={t("infoPanel.diffReviewEdit")}
												className="inline-flex h-7 items-center justify-center secondary-lift rounded-md border px-2 text-micro font-semibold text-fg-2 transition-colors"
											>
												{t("infoPanel.diffReviewEdit")}
											</button>
											<button
												type="button"
												onClick={() => onDeleteComment(comment.id)}
												aria-label={t("infoPanel.diffReviewDelete")}
												className="inline-flex h-7 items-center justify-center rounded-md border border-danger/25 bg-danger/10 px-2 text-micro font-semibold text-danger transition-colors hover:bg-danger/15"
											>
												{t("infoPanel.diffReviewDelete")}
											</button>
										</div>
									</div>
								)}
								{(comment.replies ?? []).map((reply) => (
									<div
										key={reply.id}
										data-testid="inline-comment-reply"
										className="rounded-md border-l-2 border-agent/60 bg-agent/10 px-2.5 py-1.5 text-sm text-fg whitespace-pre-wrap break-words"
									>
										<span className="mr-1.5 text-micro font-semibold uppercase tracking-[0.08em] text-fg-muted">
											{reply.author === "agent" ? t("infoPanel.diffReviewReplyAgent") : t("infoPanel.diffReviewReplyUser")}
										</span>
										{reply.body}
									</div>
								))}
								{onReplyComment && !resolved && Boolean(comment.sentAt || comment.replies?.length) && (
									<ReviewReplyField
										commentId={comment.id}
										mode={comment.replies?.[comment.replies.length - 1]?.author === "agent" ? "reply" : "addition"}
										onSubmit={(body) => onReplyComment(comment.id, body)}
									/>
								)}
							</div>
						</EditableBody>
					</div>
				);
			})}
		</div>
	);
}

/** The bubble, or its text being edited: on the user's click, and again after a restart that cut the edit off. */
function EditableBody({ comment, editing, onCancel, onSave, children }: { comment: ReviewComment; editing: boolean; onCancel: () => void; onSave: (body: string) => Promise<boolean> | undefined; children: ReactNode }) {
	const unsaved = useCommentText("edit", comment.id);
	if (!editing && unsaved.text === null) return children;
	return <EditField comment={comment} focus={editing} unsaved={unsaved} onCancel={onCancel} onSave={onSave} />;
}

function EditField({ comment, focus, unsaved, onCancel, onSave }: { comment: ReviewComment; focus: boolean; unsaved: ReturnType<typeof useCommentText>; onCancel: () => void; onSave: (body: string) => Promise<boolean> | undefined }) {
	const t = useT();
	const ref = useRef<HTMLTextAreaElement | null>(null);
	const [value, setValue] = useState(unsaved.text ?? comment.body);
	useEffect(() => {
		const textarea = ref.current;
		if (!focus || !textarea) return;
		textarea.focus();
		textarea.setSelectionRange(textarea.value.length, textarea.value.length);
	}, [focus]);
	return (
		<div className="space-y-2">
			<textarea
				ref={ref}
				value={value}
				onChange={(event) => {
					setValue(event.target.value);
					unsaved.type(event.target.value);
				}}
				rows={3}
				className="dev3-inline-comment__textarea w-full resize-y rounded-lg border border-edge bg-base px-3 py-2 text-sm text-fg outline-none transition-colors placeholder:text-fg-muted focus:border-edge-active focus:bg-elevated"
			/>
			<div className="flex items-center justify-end gap-2">
				<button
					type="button"
					onClick={() => {
						unsaved.close();
						onCancel();
					}}
					className="dev3-inline-comment__button dev3-inline-comment__button--secondary inline-flex h-8 items-center justify-center secondary-lift rounded-md border px-3 text-xs font-semibold text-fg-2 transition-colors"
				>
					{t("infoPanel.diffCommentCancel")}
				</button>
				<button
					type="button"
					onClick={() => unsaved.close(onSave(value))}
					disabled={!value.trim()}
					aria-label={t("infoPanel.diffReviewSave")}
					className="dev3-inline-comment__button dev3-inline-comment__button--primary inline-flex h-8 items-center justify-center rounded-md border border-accent bg-accent-fill px-3 text-xs font-semibold text-white transition-colors hover:bg-accent-fill-hover disabled:cursor-not-allowed disabled:border-edge disabled:bg-base disabled:text-fg-muted"
				>
					{t("infoPanel.diffReviewSave")}
				</button>
			</div>
		</div>
	);
}

/**
 * On every open thread the agent already received: `reply` when the agent has
 * the last word, `addition` otherwise. An unsent comment is edited instead.
 * Not a bubble action: the three-action budget stays intact.
 */
function ReviewReplyField({ commentId, mode, onSubmit }: { commentId: string; mode: "reply" | "addition"; onSubmit: (body: string) => Promise<boolean> }) {
	const t = useT();
	const unsent = useCommentText("reply", commentId);
	const [value, setValue] = useState(unsent.text ?? "");
	const [sending, setSending] = useState(false);
	const trimmed = value.trim();
	const field = useRef<HTMLTextAreaElement>(null);
	// A narrower panel wraps the same words into more lines.
	const width = useContainerWidth(field);
	useLayoutEffect(() => {
		const node = field.current;
		if (!node) return;
		// The box keeps its height while the field is measured, or a diff scrolled to its end jumps on every key.
		// A scrollbar at the temporary height would wrap one line more.
		const box = node.parentElement;
		if (box) box.style.minHeight = `${box.offsetHeight}px`;
		node.style.overflowY = "hidden";
		node.style.height = "auto";
		// Hidden: nothing has a size yet; the width change measures again once it is shown.
		if (node.scrollHeight) node.style.height = `${Math.min(node.scrollHeight + node.offsetHeight - node.clientHeight, REPLY_FIELD_MAX_PX)}px`;
		if (box) box.style.minHeight = "";
		node.style.overflowY = "";
	}, [value, width]);
	const placeholder = mode === "reply" ? t("infoPanel.diffReviewReplyPlaceholder") : t("infoPanel.diffReviewAdditionPlaceholder");

	const submit = () => {
		if (!trimmed || sending) return;
		setSending(true);
		onSubmit(trimmed)
			.then((sent) => {
				if (!sent) return;
				setValue("");
				unsent.close();
			})
			.finally(() => setSending(false));
	};

	return (
		<div data-testid="inline-comment-reply-form" className="relative">
			<textarea
				ref={field}
				value={value}
				onChange={(event) => {
					setValue(event.target.value);
					unsent.type(event.target.value || null);
				}}
				onKeyDown={(event) => {
					if (event.key === "Enter" && (event.metaKey || event.ctrlKey) && !event.nativeEvent.isComposing) {
						event.preventDefault();
						submit();
					}
				}}
				rows={1}
				readOnly={sending}
				aria-label={placeholder}
				placeholder={placeholder}
				className="dev3-inline-comment__textarea send-in-field-input block w-full min-h-10 [@media(pointer:coarse)]:min-h-[max(2.5rem,44px)] resize-none rounded-md border border-edge bg-base py-[0.5625rem] [@media(pointer:coarse)]:py-[max(0.5625rem,11px)] ps-2.5 pe-[max(3rem,48px)] text-sm [@media(pointer:coarse)]:leading-[max(1.25rem,20px)] text-fg outline-none transition-colors placeholder:text-fg-muted focus:border-edge-active focus:bg-elevated read-only:opacity-60"
			/>
			<SendInField
				label={mode === "reply" ? t("infoPanel.diffReviewReply") : t("infoPanel.diffReviewAddition")}
				blocked={!trimmed || sending}
				busy={sending}
				onSend={submit}
				fieldRef={field}
				testId="inline-comment-reply-send"
				secondary
				// Centres the button in the 44px row a touch field keeps, so its 44px hit area never reaches Delete above.
				className="dev3-inline-comment__send [@media(pointer:coarse)]:bottom-[max(1.25rem,22px)] [@media(pointer:coarse)]:translate-y-1/2"
			/>
		</div>
	);
}
