import type { Project, Task } from "../../shared/types";
import { mergeFollowsReviewedPr, mergedSubjectLabel } from "../../shared/reviewed-pr-merge";
import * as git from "../git";
import * as github from "../github";

/**
 * How a review task's merge state is decided this time:
 * - `pr`: every commit of the review branch is in the reviewed PR, so the task is
 *   merged exactly when that PR is; `label` names the PR for the offer.
 * - `branch`: the task carries commits the PR does not, so its own branch decides,
 *   like any other task's.
 * - `unknown`: GitHub gave no answer; read as "not merged yet".
 */
export type ReviewMergeVerdict =
	| { kind: "pr"; merged: boolean; label: string }
	| { kind: "branch" }
	| { kind: "unknown" };

/** Null for a task whose merge state its own branch decides (see `mergeFollowsReviewedPr`). */
export async function judgeReviewMerge(project: Project, task: Task, branchName: string): Promise<ReviewMergeVerdict | null> {
	const reviewedPr = mergeFollowsReviewedPr(task);
	if (!reviewedPr || !task.worktreePath) return null;
	const snapshot = await github.getPullRequestSnapshot(project, task.worktreePath, reviewedPr.number);
	if (!snapshot) return { kind: "unknown" };
	if (!await reviewBranchInsidePr(project, task, snapshot.headRefOid ?? null)) return { kind: "branch" };
	return {
		kind: "pr",
		merged: snapshot.state === "MERGED",
		label: mergedSubjectLabel(task, branchName, snapshot.title),
	};
}

/**
 * HEAD is contained in the reviewed PR: its head commit, or the remote ref the
 * review started from when that commit was never fetched. An unprovable answer
 * is "no", which hands the task to the branch checks — they offer nothing for an
 * empty branch they cannot compare.
 */
async function reviewBranchInsidePr(project: Project, task: Task, headRefOid: string | null): Promise<boolean> {
	const worktree = task.worktreePath!;
	if (headRefOid && await git.isRefMergedInto(worktree, "HEAD", headRefOid)) return true;
	const prHeadRef = task.existingBranch || (task.baseBranch ? await git.resolveCompareRef(project.path, task.baseBranch) : null);
	return !!prHeadRef && await git.isRefMergedInto(worktree, "HEAD", prHeadRef);
}
