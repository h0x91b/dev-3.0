import type { ApprovalReason } from "../../shared/approval-reason";
import { taskSeqLabel, type ApprovalRequester } from "../../shared/types";
import { isProjectSilencedForDisplay } from "../sensitive-projects";

/** The asking task's seq as the board shows it, with its variant suffix ("7-2"). */
export function requesterSeqLabel(requester: ApprovalRequester): string {
	return taskSeqLabel({ seq: requester.seq, variantIndex: requester.variantIndex ?? null });
}

/**
 * Interpolation values for the "another task asks" dialog copy. Seqs are per board,
 * so the copy always names a board; `crossBoard` picks the strings that name both.
 */
export function approvalRequesterVars(requester: ApprovalRequester, target: { seqLabel?: string; projectName?: string } | undefined) {
	const vars = {
		seq: requesterSeqLabel(requester),
		title: requester.title,
		target: target?.seqLabel ?? "",
		board: requester.projectName ?? target?.projectName ?? "",
		targetBoard: target?.projectName ?? "",
	};
	return { vars, crossBoard: !requester.sameBoard && !!requester.projectName && !!vars.targetBoard };
}

/** Stands in for a private asker's board, title and reason on plain-text surfaces, where CSS blur cannot reach. */
export const PRIVATE_REQUESTER_MASK = "••••••";

/** Streamer mode on and the asker's board is sensitive: mask everything that task wrote before any surface sees it. */
export function maskSilencedRequester<T extends { requester?: ApprovalRequester; reason?: ApprovalReason }>(request: T): T {
	const r = request.requester;
	if (!r || !isProjectSilencedForDisplay(r.projectId)) return request;
	const mask = PRIVATE_REQUESTER_MASK;
	return {
		...request,
		requester: { ...r, title: mask, ...(r.projectName ? { projectName: mask } : {}) },
		...(request.reason ? { reason: { text: mask, ...(request.reason.from ? { from: { ...request.reason.from, title: mask } } : {}) } } : {}),
	};
}
