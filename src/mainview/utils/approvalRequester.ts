import type { ApprovalReason } from "../../shared/approval-reason";
import { taskSeqLabel, type ApprovalRequester } from "../../shared/types";
import { isProjectMaskedForDisplay } from "../sensitive-projects";
import { taskLinkSlot, taskTitleSlot, type TaskLinkSlots, type TaskSeqLinkSpec } from "../components/TaskSeqLink";
import { openTaskBySeq } from "../task-ref-open";
import type { TFunction } from "../i18n";

/** The asking task's seq as the board shows it, with its variant suffix ("7-2"). */
export function requesterSeqLabel(requester: ApprovalRequester): string {
	return taskSeqLabel({ seq: requester.seq, variantIndex: requester.variantIndex ?? null });
}

/** Where the asking task's `#seq` points; null when its board is unknown. */
export function requesterLink(requester: ApprovalRequester, targetProjectId: string): TaskSeqLinkSpec | null {
	const projectId = requester.projectId ?? (requester.sameBoard ? targetProjectId : undefined);
	return projectId ? { seq: requester.seq, projectId, ...(requester.taskId ? { taskId: requester.taskId } : {}) } : null;
}

/**
 * Interpolation values for the "another task asks" dialog copy. Seqs are per board,
 * so the copy always names a board; `crossBoard` picks the strings that name both.
 * The target's board is masked here, the asker's by `maskSilencedRequester`.
 * Both seqs go in as `taskLinkSlot`s, `from` and `target`, with the links that open them;
 * the asker's title is a `taskTitleSlot` on `from`, so it opens the asker too.
 */
export function approvalRequesterVars(requester: ApprovalRequester, target: { seqLabel?: string; projectName?: string; taskId?: string } | undefined, targetProjectId: string) {
	const targetName = target?.projectName && isProjectMaskedForDisplay(targetProjectId) ? PRIVATE_REQUESTER_MASK : target?.projectName;
	const targetSeq = target?.seqLabel ? Number.parseInt(target.seqLabel, 10) : Number.NaN;
	const links: { from: TaskSeqLinkSpec | null; target: TaskSeqLinkSpec | null } = {
		from: requesterLink(requester, targetProjectId),
		target: Number.isFinite(targetSeq) ? { seq: targetSeq, projectId: targetProjectId, ...(target?.taskId ? { taskId: target.taskId } : {}) } : null,
	};
	const vars = {
		seq: taskLinkSlot("from", requesterSeqLabel(requester)),
		title: taskTitleSlot("from", requester.title),
		target: target?.seqLabel ? taskLinkSlot("target", target.seqLabel) : "",
		board: requester.projectName ?? targetName ?? "",
		targetBoard: targetName ?? "",
	};
	return { vars, links, crossBoard: !requester.sameBoard && !!requester.projectName && !!vars.targetBoard };
}

/** Stands in for a private asker's board, title and reason on plain-text surfaces, where CSS blur cannot reach. */
export const PRIVATE_REQUESTER_MASK = "••••••";

/** Streamer mode on and the asker's board is sensitive, or not yet known to be public: mask everything that task wrote before any surface sees it. */
export function maskSilencedRequester<T extends { requester?: ApprovalRequester; reason?: ApprovalReason }>(request: T): T {
	const r = request.requester;
	if (!r || !isProjectMaskedForDisplay(r.projectId)) return request;
	const mask = PRIVATE_REQUESTER_MASK;
	return {
		...request,
		requester: { ...r, title: mask, ...(r.projectName ? { projectName: mask } : {}) },
		...(request.reason ? { reason: { text: mask, ...(request.reason.from ? { from: { ...request.reason.from, title: mask } } : {}) } } : {}),
	};
}

/**
 * The asking and the asked-about task as links. With `park` the ask can wait on its
 * task's bar, so opening either parks it first; without, the dialog stays and the
 * task opens behind it. Either way, following a link never answers.
 */
export function approvalDialogLinks(
	links: ReturnType<typeof approvalRequesterVars>["links"],
	t: TFunction,
	openTarget?: () => void,
	park?: () => void,
): TaskLinkSlots {
	const behind = t("taskRef.openBehindDialog");
	const from = links.from;
	return {
		from: from && (park
			? { ...from, hint: t("completionStrip.openRequesterHint"), onOpen: () => { park(); void openTaskBySeq(from, { t }); } }
			: { ...from, hint: behind }),
		target: links.target && (openTarget
			? { ...links.target, hint: t("completionStrip.openTaskHint"), onOpen: openTarget }
			: { ...links.target, hint: behind }),
	};
}
