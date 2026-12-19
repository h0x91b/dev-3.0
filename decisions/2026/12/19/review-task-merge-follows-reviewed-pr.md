# A review task is merged exactly when the PR it reviews is

## Context
A pr-review task (`dev3 task create --pr N`) checks out the reviewed PR's head and adds no commits. Its `baseBranch` is that head branch, and its agent renames the local branch (`chore/dev3-review-pr-N`). The merge watcher compared the renamed branch against `origin/<PR head>` — identical commits — and every git proof (content check, reflog tip, `gh pr list --head`) read the empty branch as merged. The review of PR #2672 got the "Branch merged" offer about 21 hours before that PR actually merged. The old guard (`baseBranch === branchName` → project base) only covered the never-renamed case.

## Decision
`mergeFollowsReviewedPr(task)` (`src/shared/reviewed-pr-merge.ts`) returns the stored `task.reviewedPr` for a pr-review or foreign-code task. When it is set, git is never asked: `readReviewedPrMerge` (`src/bun/lifecycle/reviewed-pr-merge.ts`) reads the PR by number, and MERGED is the only state that counts. Every place that decides "merged" uses it: the merge watcher (`checkMergedBranches`), the replay of pending offers (`listPendingMergeOffers`, which also withdraws offers older versions raised for the branch), and `getBranchStatus().mergedByContent`, which drives the info-panel offer. The PR poller's own-PR merge offer (`reportTaskPrStatus`) stays out for these tasks so one path owns the offer. The offer names `#N title` in place of the branch (`mergedSubjectLabel`, carried as `label` on `mergeDetected`). `reviewedPr.title` is stored at creation for the client-side path.

## Risks
GitHub unreachable means no offer until it answers; acceptable, since a review is never "done" without the merge. A review task with no stored `reviewedPr` (older record, lookup failed) still uses the branch checks, including the renamed-branch false positive — the renderer's `resolveReviewedPr` backfill usually fills it on first view.

## Alternatives considered
Fixing the base resolution (compare a renamed review branch against the project base): still says "merged" for an empty branch whenever the PR head is already in main, and never proves the reviewed PR merged rather than some other path. Detecting via the PR poller by `headRefName`: breaks on the very rename that caused this.
