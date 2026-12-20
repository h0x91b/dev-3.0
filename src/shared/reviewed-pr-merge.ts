import type { ReviewedPullRequest } from "./types/pull-requests";
import type { Task } from "./types/task";

/**
 * The PR whose merge decides a review task's merge state, or null when the task's
 * own branch decides it (every other task, and a review task with no linked PR).
 * A review task's branch has no commits of its own, so its branch always looks
 * merged; only the reviewed PR landing means the review is done.
 */
export function mergeFollowsReviewedPr(
	task: Pick<Task, "taskType" | "foreignCode" | "reviewedPr">,
): ReviewedPullRequest | null {
	if (task.taskType !== "pr-review" && !task.foreignCode) return null;
	return task.reviewedPr ?? null;
}

/** What the "branch merged" offer names as landed: the reviewed PR, or else the branch. */
export function mergedSubjectLabel(
	task: Pick<Task, "taskType" | "foreignCode" | "reviewedPr">,
	branchName: string,
	reviewedPrTitle?: string | null,
): string {
	const pr = mergeFollowsReviewedPr(task);
	if (!pr) return branchName;
	const title = (reviewedPrTitle ?? pr.title)?.trim();
	return title ? `#${pr.number} ${title}` : `#${pr.number}`;
}
