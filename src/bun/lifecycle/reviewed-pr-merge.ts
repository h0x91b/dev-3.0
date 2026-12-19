import type { Project, ReviewedPullRequest } from "../../shared/types";
import * as github from "../github";

export interface ReviewedPrMergeRead {
	merged: boolean;
	title: string | null;
}

/**
 * Has the PR a review task reviews merged into its base? Identified by number
 * alone: the review branch may be renamed and never carries the PR's head name.
 * Null when GitHub gave no answer, which callers read as "not merged yet".
 */
export async function readReviewedPrMerge(
	project: Project,
	worktreePath: string,
	pr: ReviewedPullRequest,
): Promise<ReviewedPrMergeRead | null> {
	const snapshot = await github.getPullRequestSnapshot(project, worktreePath, pr.number);
	if (!snapshot) return null;
	return { merged: snapshot.state === "MERGED", title: snapshot.title || pr.title || null };
}
