import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { REVIEW_CHAT_EXCERPT_LIMIT, type ReviewChatTextAnchor, type ReviewComment } from "../../shared/review";
import { unsentKey } from "../../shared/unsent-text";
import { useT } from "../i18n";
import { useAdoptions } from "../unsent-text";
import { unsentBox } from "./unsent-box";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { ReviewComposer } from "../review/ReviewComposer";
import { ReviewOwner } from "../review/review-drafts";
import { ReviewThreadView } from "../review/ReviewThreadView";
import { useReviewSend } from "../review/useReviewSend";
import { useTaskReview } from "../review/useTaskReview";
import { useChatTextMenu } from "./ChatTextMenu";
import { HARNESS_COLUMN } from "./column";

const ICON = "'JetBrainsMono Nerd Font Mono'";
interface ReplyDraft {
	excerpt: string;
	body: string;
}

/** An open reply comment per chat: switching tasks or a restart loses nothing. */
const drafts = unsentBox<ReplyDraft>("comment", ({ body }) => body);
const draftKey = (chatKey: string) => unsentKey(chatKey, "comment");

export function forgetReplyCommentDrafts(): void {
	drafts.clear();
}

export function isChatComment(comment: ReviewComment): comment is ReviewComment & { anchor: ReviewChatTextAnchor } {
	return comment.anchor.kind === "chat-text";
}

/** The quoted selection, as text: never parsed, so markup or a command inside it stays inert. */
export function ReplyQuote({ text }: { text: string }) {
	const t = useT();
	const ref = useRef<HTMLQuoteElement>(null);
	// A long quote scrolls; WebKit only scrolls a region by keyboard once it can take focus.
	const [scrolls, setScrolls] = useState(false);
	useLayoutEffect(() => {
		const node = ref.current;
		if (node) setScrolls(node.scrollHeight > node.clientHeight);
	}, [text]);
	return (
		<blockquote
			ref={ref}
			{...(scrolls && { tabIndex: 0, "aria-label": t("harness.replyCommentQuoteLabel") })}
			data-testid="reply-comment-quote"
			className="max-h-24 overflow-y-auto whitespace-pre-wrap break-words border-s-2 border-accent/50 ps-2.5 text-xs leading-relaxed text-fg-2"
		>
			{text}
		</blockquote>
	);
}

interface UseReplyCommentsOptions {
	projectId: string;
	taskId: string;
	review: ReviewComment[] | undefined;
	/** The transcript's scroller: the text menu is placed in its content, so it scrolls with the text it belongs to. */
	scrollRef: RefObject<HTMLDivElement | null>;
	/** Focus goes back to the chat composer when a reply comment is added or dropped; its draft is untouched. */
	composerInput: RefObject<HTMLTextAreaElement | null>;
	/** The menu's other way to talk about the text: in a discussion beside it (Discussions.tsx). */
	onDiscuss?: (range: Range, excerpt: string) => void;
	/** A new discussion is still on its way: the item waits for it. */
	discussSending?: boolean;
}

/**
 * Select or right-click text in one of the agent's replies → `Write in chat` in the
 * chat text menu → the shared review composer with the text quoted → a task review comment
 * (`chat-text`), sent through the one review send path. The menu lives in the transcript, the
 * composer and the unsent comments in a dock above the chat composer; neither exists without a reason.
 */
export function useReplyComments({ projectId, taskId, review: stored, scrollRef, composerInput, onDiscuss, discussSending }: UseReplyCommentsOptions): { menu: ReactNode; dock: ReactNode } {
	const t = useT();
	const owner = harnessOwnerTaskId(taskId);
	const reviewTask = useMemo(() => ({ id: owner, review: stored }), [owner, stored]);
	const review = useTaskReview(reviewTask, projectId);
	const send = useReviewSend(owner, projectId, review);
	const [pending, setPending] = useState<string | null>(() => drafts.get(draftKey(taskId))?.excerpt ?? null);
	const adopted = useAdoptions(draftKey(taskId));
	useEffect(() => {
		if (adopted) setPending(drafts.get(draftKey(taskId))?.excerpt ?? null);
	}, [adopted, taskId]);
	// Read by submit: a second submit before the re-render finds it spent and adds nothing.
	const pendingRef = useRef<string | null>(null);
	pendingRef.current = pending;
	const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
	const close = useCallback((saved?: Promise<boolean>) => {
		drafts.delete(draftKey(taskId), saved);
		setPending(null);
		void saved?.then((ok) => { if (!ok) setPending(drafts.get(draftKey(taskId))?.excerpt ?? null); });
		composerInput.current?.focus();
	}, [composerInput, taskId]);

	const start = useCallback((excerpt: string) => {
		drafts.set(draftKey(taskId), { excerpt, body: "" });
		setPending(excerpt);
	}, [taskId]);
	const textMenu = useChatTextMenu({ taskId, scrollRef, onComment: start, onDiscuss, discussSending });

	useEscapeKey(() => {
		if (textMenu.isOpen) textMenu.close();
		else if (pending !== null) close();
	}, { enabled: pending !== null || textMenu.isOpen, popup: textMenu.isOpen });

	const keepDraftBody = useCallback((body: string) => {
		const draft = drafts.get(draftKey(taskId));
		if (draft && draft.body !== body) drafts.set(draftKey(taskId), { ...draft, body });
	}, [taskId]);

	const submit = (body: string, andSend: boolean) => {
		const excerpt = pendingRef.current;
		if (excerpt === null || excerpt.length > REVIEW_CHAT_EXCERPT_LIMIT) return;
		pendingRef.current = null;
		const comment: ReviewComment = { id: crypto.randomUUID(), body, createdAt: new Date().toISOString(), anchor: { kind: "chat-text", excerpt }, conversation: taskId };
		close(review.add(comment));
		if (andSend) send.sendOne(comment);
	};

	const unsent = review.comments.filter((comment) => isChatComment(comment) && !comment.sentAt && !comment.resolvedAt);
	const batch = unsent.filter((comment) => !send.sendingCommentIds[comment.id]);
	const anySending = batch.length < unsent.length;

	const dock = pending !== null || unsent.length > 0 ? (
		<section
			aria-label={t("harness.replyCommentsTitle")}
			data-testid="reply-comments-dock"
			data-chat-edge="frame"
			className={`${HARNESS_COLUMN} flex max-h-[40%] min-h-0 shrink-0 flex-col pt-3`}
		>
			<div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-edge bg-raised">
				<div className="flex items-center gap-2 border-b border-edge px-3 py-2">
					<h2 className="text-micro font-semibold uppercase tracking-wider text-fg-muted">{t("harness.replyCommentsTitle")}</h2>
					{unsent.length > 0 && <span data-testid="reply-comments-count" className="font-mono text-micro text-fg-3">{unsent.length}</span>}
					{(batch.length > 0 || send.batchSending) && (
						<button
							type="button"
							data-testid="reply-comments-send-all"
							disabled={send.batchSending || anySending}
							onClick={() => send.sendAll(batch)}
							className="ms-auto inline-flex h-7 items-center gap-1.5 secondary-lift rounded-md border border-edge bg-base px-2 text-micro font-semibold text-fg-2 transition-colors hover:bg-elevated-hover disabled:cursor-not-allowed disabled:text-fg-muted"
						>
							<span aria-hidden="true" className="text-sm-plus leading-none" style={{ fontFamily: ICON }}>{"\uf1d8"}</span>
							<span>{send.batchSending ? t("infoPanel.diffReviewExportSendSending") : t.plural("artifactViewer.reviewSendAll", batch.length)}</span>
						</button>
					)}
				</div>
				<div className="min-h-0 flex-1 overflow-y-auto">
					{pending !== null && (
						<div data-testid="reply-comment-composer">
							<ReviewComposer
								key={adopted}
								anchorLabel=""
								title={t("harness.replyCommentComposerTitle")}
								placeholder={t("harness.replyCommentPlaceholder")}
								context={<ReplyQuote text={pending} />}
								initialValue={drafts.get(draftKey(taskId))?.body}
								onTextChange={keepDraftBody}
								onCancel={() => close()}
								onSubmit={(body) => submit(body, false)}
								onSubmitAndSend={(body) => submit(body, true)}
							/>
						</div>
					)}
					{unsent.map((comment) => (
						<ReviewOwner key={comment.id} value={owner}>
						<div data-testid="reply-comment-thread">
							<ReviewThreadView
								comments={[comment]}
								label={t("harness.replyCommentQuoteLabel")}
								context={<ReplyQuote text={comment.anchor.kind === "chat-text" ? comment.anchor.excerpt : ""} />}
								registerCommentRef={() => {}}
								editingCommentId={editingCommentId}
								onStartEdit={setEditingCommentId}
								onCancelEdit={() => setEditingCommentId(null)}
								onSaveEdit={(id, body) => {
									const trimmed = body.trim();
									setEditingCommentId(null);
									return trimmed ? review.update(id, trimmed) : undefined;
								}}
								onDeleteComment={(id) => {
									void review.remove(id);
									setEditingCommentId(null);
								}}
								onSendComment={(id) => {
									const target = unsent.find((item) => item.id === id);
									if (target && !send.batchSending) send.sendOne(target);
								}}
								sendingCommentIds={send.sendingCommentIds}
							/>
						</div>
						</ReviewOwner>
					))}
				</div>
			</div>
		</section>
	) : null;

	return { menu: textMenu.menu, dock };
}
