import { harnessOwnerTaskId } from "../../shared/harness-chats";
import { type ReactNode, type RefObject, useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { REVIEW_CHAT_EXCERPT_LIMIT, type ReviewChatTextAnchor, type ReviewComment } from "../../shared/review";
import { useLocale, useT } from "../i18n";
import { useEscapeKey } from "../hooks/useEscapeKey";
import { ReviewComposer } from "../review/ReviewComposer";
import { ReviewThreadView } from "../review/ReviewThreadView";
import { useReviewSend } from "../review/useReviewSend";
import { useTaskReview } from "../review/useTaskReview";
import { HARNESS_COLUMN } from "./column";
import { readReplySelection } from "./reply-selection";

const ICON = "'JetBrainsMono Nerd Font Mono'";
/** Gap between the selection and the chip, and the chip's height: enough to flip it above near the bottom edge. */
const CHIP_GAP = 6;
const CHIP_HEIGHT = 32;
const EDGE = 8;
/** How long a selection must hold still, with no pointer down, before the chip shows (keyboard and touch selections). */
const SETTLE_MS = 200;

interface ChipSpot {
	excerpt: string;
	/** Over the quote limit: the chip says how much to select instead of offering a comment that would cut it. */
	tooLong: boolean;
	top: number;
	/** The selection's end, in the scroller's content coordinates; the chip is clamped to the edges after it renders. */
	left: number;
}

interface ReplyDraft {
	excerpt: string;
	body: string;
}

/** An open reply comment per task, kept in memory for this window so switching tasks and back loses nothing. */
const drafts = new Map<string, ReplyDraft>();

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
	/** The transcript's scroller: the chip is placed in its content, so it scrolls with the text it belongs to. */
	scrollRef: RefObject<HTMLDivElement | null>;
	/** Focus goes back to the chat composer when a reply comment is added or dropped; its draft is untouched. */
	composerInput: RefObject<HTMLTextAreaElement | null>;
}

/**
 * Select text in one of the agent's replies → `Add comment` beside the selection → the
 * shared review composer with the selection quoted → a task review comment (`chat-text`),
 * sent through the one review send path. The chip lives in the transcript, the composer and
 * the unsent comments in a dock above the chat composer; neither exists without a reason.
 */
export function useReplyComments({ projectId, taskId, review: stored, scrollRef, composerInput }: UseReplyCommentsOptions): { chip: ReactNode; dock: ReactNode } {
	const t = useT();
	const [locale] = useLocale();
	const owner = harnessOwnerTaskId(taskId);
	const reviewTask = useMemo(() => ({ id: owner, review: stored }), [owner, stored]);
	const review = useTaskReview(reviewTask, projectId);
	const send = useReviewSend(owner, projectId, review);
	const [spot, setSpot] = useState<ChipSpot | null>(null);
	const [pending, setPending] = useState<string | null>(() => drafts.get(taskId)?.excerpt ?? null);
	// Read by submit: a second submit before the re-render finds it spent and adds nothing.
	const pendingRef = useRef<string | null>(null);
	pendingRef.current = pending;
	const [editingCommentId, setEditingCommentId] = useState<string | null>(null);
	const chipRef = useRef<HTMLElement>(null);
	const pointerDown = useRef(false);
	const settle = useRef<ReturnType<typeof setTimeout> | null>(null);

	// WebKit drops the selection when a button takes focus; a focused chip keeps the quote it already holds.
	const chipFocused = useCallback(() => chipRef.current !== null && document.activeElement === chipRef.current, []);

	const measure = useCallback(() => {
		const scroller = scrollRef.current;
		const selected = readReplySelection(window.getSelection(), scroller);
		if (!scroller || !selected) {
			if (!chipFocused()) setSpot(null);
			return;
		}
		const rects = typeof selected.range.getClientRects === "function" ? selected.range.getClientRects() : null;
		const whole = selected.range.getBoundingClientRect();
		const first = rects?.[0] ?? whole;
		const last = rects?.[rects.length - 1] ?? whole;
		const host = scroller.getBoundingClientRect();
		const below = last.bottom + CHIP_GAP + CHIP_HEIGHT <= host.bottom;
		const top = (below ? last.bottom + CHIP_GAP : first.top - CHIP_GAP - CHIP_HEIGHT) - host.top + scroller.scrollTop;
		setSpot({ excerpt: selected.excerpt, tooLong: selected.excerpt.length > REVIEW_CHAT_EXCERPT_LIMIT, top: Math.max(scroller.scrollTop, top), left: last.right - host.left + scroller.scrollLeft });
	}, [scrollRef, chipFocused]);

	useEffect(() => {
		const clearSettle = () => {
			if (settle.current) clearTimeout(settle.current);
			settle.current = null;
		};
		const onDown = () => {
			pointerDown.current = true;
		};
		const onUp = () => {
			pointerDown.current = false;
			clearSettle();
			// After this event's default action, so a click that collapses the selection is seen collapsed.
			settle.current = setTimeout(measure, 0);
		};
		const onChange = () => {
			const selection = window.getSelection();
			if (!selection || selection.isCollapsed) {
				clearSettle();
				if (!chipFocused()) setSpot(null);
				return;
			}
			if (pointerDown.current) return;
			clearSettle();
			settle.current = setTimeout(measure, SETTLE_MS);
		};
		document.addEventListener("pointerdown", onDown, true);
		document.addEventListener("pointerup", onUp, true);
		document.addEventListener("selectionchange", onChange);
		return () => {
			clearSettle();
			document.removeEventListener("pointerdown", onDown, true);
			document.removeEventListener("pointerup", onUp, true);
			document.removeEventListener("selectionchange", onChange);
		};
	}, [measure, chipFocused]);

	// Streamed text above the selection moves it, and a reply that finished streaming starts offering a comment.
	useEffect(() => {
		const content = scrollRef.current?.firstElementChild;
		if (!spot || !content || typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(() => measure());
		observer.observe(content);
		return () => observer.disconnect();
	}, [spot !== null, measure, scrollRef]);

	// Centred under the selection's end and kept inside the scroller, again whenever the chip's width changes
	// (the icon font arriving). `w-max` makes that width independent of `left`: otherwise the observer and the
	// placement chase each other near the right edge.
	useLayoutEffect(() => {
		const chip = chipRef.current;
		const scroller = scrollRef.current;
		if (!chip || !scroller || !spot) return;
		const place = () => {
			const max = scroller.scrollLeft + scroller.clientWidth - chip.offsetWidth - EDGE;
			chip.style.left = `${Math.max(scroller.scrollLeft + EDGE, Math.min(spot.left - chip.offsetWidth / 2, max))}px`;
		};
		place();
		if (typeof ResizeObserver === "undefined") return;
		const observer = new ResizeObserver(place);
		observer.observe(chip);
		return () => observer.disconnect();
	}, [spot, scrollRef]);

	const close = useCallback(() => {
		drafts.delete(taskId);
		setPending(null);
		composerInput.current?.focus();
	}, [composerInput, taskId]);

	useEscapeKey(() => {
		if (pending !== null) close();
		else setSpot(null);
	}, { enabled: pending !== null || spot !== null });

	const take = () => {
		if (!spot || spot.tooLong) return;
		drafts.set(taskId, { excerpt: spot.excerpt, body: "" });
		setPending(spot.excerpt);
		setSpot(null);
		window.getSelection()?.removeAllRanges();
	};

	const keepDraftBody = useCallback((body: string) => {
		const draft = drafts.get(taskId);
		if (draft) draft.body = body;
	}, [taskId]);

	const submit = (body: string, andSend: boolean) => {
		const excerpt = pendingRef.current;
		if (excerpt === null || excerpt.length > REVIEW_CHAT_EXCERPT_LIMIT) return;
		pendingRef.current = null;
		const comment: ReviewComment = { id: crypto.randomUUID(), body, createdAt: new Date().toISOString(), anchor: { kind: "chat-text", excerpt } };
		void review.add(comment);
		close();
		if (andSend) send.sendOne(comment);
	};

	const unsent = review.comments.filter((comment) => isChatComment(comment) && !comment.sentAt && !comment.resolvedAt);
	const batch = unsent.filter((comment) => !send.sendingCommentIds[comment.id]);
	const anySending = Object.keys(send.sendingCommentIds).length > 0;

	const number = new Intl.NumberFormat(locale);
	const chip = spot && pending === null && spot.tooLong ? (
		<div
			ref={(node) => { chipRef.current = node; }}
			role="status"
			data-testid="reply-comment-too-long"
			style={{ top: spot.top, left: spot.left }}
			className="absolute z-10 inline-flex min-h-8 w-max max-w-[26rem] items-center gap-1.5 text-pretty rounded-md border border-edge bg-overlay px-3 py-1.5 text-xs text-fg-2 shadow-lg"
		>
			<span aria-hidden="true" className="text-sm-plus leading-none text-fg-3" style={{ fontFamily: ICON }}>{"\uf05a"}</span>
			<span>{t("harness.replyCommentTooLong", { limit: number.format(REVIEW_CHAT_EXCERPT_LIMIT), length: number.format(spot.excerpt.length) })}</span>
		</div>
	) : spot && pending === null ? (
		<button
			ref={(node) => { chipRef.current = node; }}
			type="button"
			data-testid="reply-comment-selection"
			style={{ top: spot.top, left: spot.left }}
			// Keeps the selection: a mousedown on a button would otherwise collapse it before the click.
			onMouseDown={(event) => event.preventDefault()}
			onClick={take}
			onBlur={() => {
				if (window.getSelection()?.isCollapsed !== false) setSpot(null);
			}}
			className="absolute z-10 inline-flex h-8 w-max items-center gap-1.5 whitespace-nowrap rounded-md border border-accent bg-accent-fill px-3 text-xs font-semibold text-white shadow-lg transition-[background-color,transform] duration-150 ease-[cubic-bezier(0.2,0,0,1)] hover:bg-accent-fill-hover motion-safe:active:scale-[0.96]"
		>
			<span aria-hidden="true" className="text-sm-plus leading-none" style={{ fontFamily: ICON }}>{"\uf075"}</span>
			<span>{t("harness.replyCommentAction")}</span>
		</button>
	) : null;

	const dock = pending !== null || unsent.length > 0 ? (
		<section
			aria-label={t("harness.replyCommentsTitle")}
			data-testid="reply-comments-dock"
			className={`${HARNESS_COLUMN} flex max-h-[40%] min-h-0 shrink-0 flex-col pt-3`}
		>
			<div className="flex min-h-0 flex-col overflow-hidden rounded-lg border border-edge bg-raised">
				<div className="flex items-center gap-2 border-b border-edge px-3 py-2">
					<h2 className="text-micro font-semibold uppercase tracking-wider text-fg-muted">{t("harness.replyCommentsTitle")}</h2>
					{unsent.length > 0 && <span data-testid="reply-comments-count" className="font-mono text-micro text-fg-3">{unsent.length}</span>}
					{batch.length > 0 && (
						<button
							type="button"
							data-testid="reply-comments-send-all"
							disabled={send.batchSending || anySending}
							onClick={() => send.sendAll(batch)}
							className="ms-auto inline-flex h-7 items-center gap-1.5 rounded-md border border-edge bg-base px-2 text-micro font-semibold text-fg-2 transition-colors hover:bg-elevated-hover disabled:cursor-not-allowed disabled:text-fg-muted"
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
								anchorLabel=""
								title={t("harness.replyCommentComposerTitle")}
								placeholder={t("harness.replyCommentPlaceholder")}
								context={<ReplyQuote text={pending} />}
								initialValue={drafts.get(taskId)?.body}
								onTextChange={keepDraftBody}
								onCancel={close}
								onSubmit={(body) => submit(body, false)}
								onSubmitAndSend={(body) => submit(body, true)}
							/>
						</div>
					)}
					{unsent.map((comment) => (
						<div key={comment.id} data-testid="reply-comment-thread">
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
									if (trimmed) void review.update(id, trimmed);
									setEditingCommentId(null);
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
					))}
				</div>
			</div>
		</section>
	) : null;

	return { chip, dock };
}
