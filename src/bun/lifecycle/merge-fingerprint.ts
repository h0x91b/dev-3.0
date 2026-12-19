import type { Task } from "../../shared/types";
import * as git from "../git";
import { mergeFollowsReviewedPr } from "../../shared/reviewed-pr-merge";
import type { MergeCompletionFingerprint } from "./merge-prompt";

/**
 * Identity of "this exact merged head", used to decide whether a merge-completion
 * prompt for it was already answered. Lives apart from the pollers so the
 * lifecycle executor can reuse it without importing the activity module.
 */
export async function getMergeCompletionFingerprint(
	task: Pick<Task, "id" | "worktreePath" | "branchName" | "taskType" | "foreignCode" | "reviewedPr">,
	branchName: string | null,
): Promise<MergeCompletionFingerprint> {
	const resolvedBranchName = branchName || task.branchName || task.id;
	// A review branch's HEAD never moves, so without the PR in its identity an
	// answer to an offer raised before the PR merged would silence the real one.
	const reviewedPr = mergeFollowsReviewedPr(task);
	const prSuffix = reviewedPr ? `:pr${reviewedPr.number}` : "";
	if (task.worktreePath) {
		const headSha = await git.getHeadSha(task.worktreePath);
		if (headSha) {
			return {
				fingerprint: `v1:${resolvedBranchName}:${headSha}${prSuffix}`,
				precise: true,
			};
		}
	}
	return {
		fingerprint: `fallback:${resolvedBranchName}${prSuffix}`,
		precise: false,
	};
}
