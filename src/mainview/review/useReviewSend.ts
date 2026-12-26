import { useCallback, useRef, useState } from "react";
import { buildReviewPrompt, type ReviewComment } from "../../shared/review";
import { heldBehindPrompt } from "../../shared/agent-prompt-delivery";
import { api } from "../rpc";
import { toast } from "../toast";
import { useT } from "../i18n";
import type { TaskReviewApi } from "./useTaskReview";

/** Items grouped by the chat they are for, in order. */
export function byConversation<T extends { conversation?: string }>(items: readonly T[]): T[][] {
	const groups = new Map<string | undefined, T[]>();
	for (const item of items) groups.set(item.conversation, [...(groups.get(item.conversation) ?? []), item]);
	return [...groups.values()];
}

/**
 * The one send path every review surface uses: prompt built from the shared
 * serializer, typed into the task's agent pane, comments marked sent — never
 * deleted (decision `never-destroy-a-review-on-send`).
 */
export function useReviewSend(taskId: string, projectId: string | undefined, review: TaskReviewApi) {
	const t = useT();
	const [sendingCommentIds, setSendingCommentIds] = useState<Record<string, boolean>>({});
	const [batchSending, setBatchSending] = useState(false);
	// The state above re-renders the buttons; these refs refuse a second click that lands before the re-render.
	const inFlight = useRef(new Set<string>());
	const batchInFlight = useRef(false);

	const sendComments = useCallback((comments: ReviewComment[], onDone?: () => void) => {
		if (!projectId || comments.length === 0) {
			onDone?.();
			return;
		}
		// Each chat gets its own comments: a batch may hold some on pictures two chats showed.
		const send = (part: ReviewComment[]) => api.request.sendAgentMessageNow({
			taskId,
			projectId,
			text: buildReviewPrompt(part.map((comment) => ({
				id: comment.id,
				anchor: comment.anchor,
				comment: comment.body,
				origin: "local",
				author: null,
			}))),
			...(part[0].conversation && { conversation: part[0].conversation }),
		})
			.then((result) => {
				review.markSent(part.map((comment) => comment.id));
				// Held behind the agent's open prompt: the host's toast says so instead.
				if (!heldBehindPrompt(result)) toast.success(result?.spilledPath
					? t("infoPanel.diffReviewSendCommentSuccessFile", { path: result.spilledPath })
					: t("infoPanel.diffReviewSendCommentSuccess"), { taskId });
			})
			.catch((err) => {
				toast.error(t("infoPanel.diffReviewSendCommentFailed", { error: String(err) }), { taskId });
			});
		void Promise.all(byConversation(comments).map(send)).finally(() => onDone?.());
	}, [projectId, review, t, taskId]);

	const sendOne = useCallback((comment: ReviewComment) => {
		if (inFlight.current.has(comment.id)) return;
		inFlight.current.add(comment.id);
		setSendingCommentIds((ids) => ({ ...ids, [comment.id]: true }));
		sendComments([comment], () => {
			inFlight.current.delete(comment.id);
			setSendingCommentIds((ids) => {
				const next = { ...ids };
				delete next[comment.id];
				return next;
			});
		});
	}, [sendComments]);

	const sendAll = useCallback((comments: ReviewComment[]) => {
		if (batchInFlight.current || comments.length === 0) return;
		batchInFlight.current = true;
		setBatchSending(true);
		sendComments(comments, () => {
			batchInFlight.current = false;
			setBatchSending(false);
		});
	}, [sendComments]);

	const replyingIds = useRef(new Set<string>());

	/**
	 * Answers the agent inside a thread: the whole thread goes to the agent first,
	 * and the reply is stored only once delivery is not refused — a failed send
	 * keeps the draft and leaves no reply the agent never saw. Never resolves,
	 * never touches `sentAt`. Resolves to whether the text left dev3.
	 */
	const sendReply = useCallback(async (comment: ReviewComment, body: string): Promise<boolean> => {
		const trimmed = body.trim();
		if (!projectId || !trimmed || replyingIds.current.has(comment.id)) return false;
		replyingIds.current.add(comment.id);
		try {
			const text = buildReviewPrompt([{
				id: comment.id,
				anchor: comment.anchor,
				comment: comment.body,
				origin: "local",
				author: null,
				replies: [...(comment.replies ?? []), { author: "user", body: trimmed }],
			}]);
			let spilledPath: string | null = null;
			let held = false;
			try {
				const result = await api.request.sendAgentMessageNow({ taskId, projectId, text, ...(comment.conversation && { conversation: comment.conversation }) });
				spilledPath = result?.spilledPath ?? null;
				held = heldBehindPrompt(result);
			} catch (err) {
				toast.error(t("infoPanel.diffReviewReplyFailed", { error: String(err) }), { taskId });
				return false;
			}
			await review.reply(comment.id, trimmed);
			if (!held) toast.success(spilledPath
				? t("infoPanel.diffReviewSendCommentSuccessFile", { path: spilledPath })
				: t("infoPanel.diffReviewReplySent"), { taskId });
			return true;
		} finally {
			replyingIds.current.delete(comment.id);
		}
	}, [projectId, review, t, taskId]);

	return { sendComments, sendOne, sendAll, sendReply, sendingCommentIds, batchSending };
}
