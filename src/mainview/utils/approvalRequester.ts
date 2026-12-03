import { taskSeqLabel, type ApprovalRequester } from "../../shared/types";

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
