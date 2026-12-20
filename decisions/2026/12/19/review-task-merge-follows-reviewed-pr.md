# A review task is merged exactly when the PR it reviews is

## Context
A pr-review task (`dev3 task create --pr N`) checks out the reviewed PR's head and adds no commits. Its `baseBranch` is that head branch, and its agent renames the local branch (`chore/dev3-review-pr-N`). The merge watcher compared the renamed branch against `origin/<PR head>` — identical commits — and every git proof (content check, reflog tip, `gh pr list --head`) read the empty branch as merged. The review of PR #2672 got the "Branch merged" offer about 21 hours before that PR actually merged. The old guard (`baseBranch === branchName` → project base) only covered the never-renamed case.

## Decision
`mergeFollowsReviewedPr(task)` (`src/shared/reviewed-pr-merge.ts`) returns the stored `task.reviewedPr` for a pr-review or foreign-code task. `judgeReviewMerge` (`src/bun/lifecycle/reviewed-pr-merge.ts`) reads that PR by number and returns one of three verdicts:
- `pr`: HEAD is inside the PR (an ancestor of its `headRefOid`, or of the remote ref the review started from). The task is then merged exactly when the PR is MERGED, and git is not asked.
- `branch`: the task has commits the PR does not carry, for example a `--branch` takeover. Its own branch decides, like any other task's, so the "nothing left" offer and the unmerged-commits warning on completion stay honest.
- `unknown`: GitHub gave no answer, which counts as "not merged yet".

Every place that decides "merged" uses the verdict:
- the merge watcher (`checkMergedBranches`);
- the pending-offer replay (`listPendingMergeOffers`), which reads all offers in parallel so an unreachable GitHub costs one read bound, not one per offer;
- `getBranchStatus().mergedByContent`.

The own-PR poller (`reportTaskPrStatus`) skips its offer only when its PR *is* the reviewed PR. The offer names `#N title` (`mergedSubjectLabel`, carried as `label` on `mergeDetected`).

The merge fingerprint of such a task ends in `:pr<N>` (`getMergeCompletionFingerprint`). A review branch's HEAD never moves, so without that suffix a "not now" given to a premature offer from an older version would silence the real one forever. Prompts stored under the old fingerprint stop matching, and the replay drops them.

`findPullRequestForHead` links a closed or merged PR only when its head commit is the one the review sits on, so a reused branch name cannot tie a fresh review to an old merged PR.

## Risks
- While GitHub is unreachable there is no offer. That is acceptable: a review is never "done" without the merge.
- A review task with no stored `reviewedPr` (an older record, or a failed lookup) still uses the branch checks, including the renamed-branch false positive. The renderer's `resolveReviewedPr` backfill usually fills it on first view.
- If neither the PR's head commit nor its remote ref is available locally, the verdict is `branch`. The branch checks then find nothing to compare and offer nothing, which is the safe direction.

## Alternatives considered
Fixing the base resolution (compare a renamed review branch against the project base): still says "merged" for an empty branch whenever the PR head is already in main, and never proves the reviewed PR merged rather than some other path. Detecting via the PR poller by `headRefName`: breaks on the very rename that caused this.
