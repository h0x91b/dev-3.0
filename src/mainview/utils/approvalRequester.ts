import type { ApprovalRequester } from "../../shared/types";

/**
 * Interpolation values for the "another task asks" dialog copy. Seqs are per board,
 * so the copy always names a board; `crossBoard` picks the strings that name both.
 */
export function approvalRequesterVars(requester: ApprovalRequester, target: { seqLabel?: string; projectName?: string } | undefined) {
	const vars = {
		seq: String(requester.seq),
		title: requester.title,
		target: target?.seqLabel ?? "",
		board: requester.projectName ?? target?.projectName ?? "",
		targetBoard: target?.projectName ?? "",
	};
	return { vars, crossBoard: !requester.sameBoard && !!requester.projectName && !!vars.targetBoard };
}
