# Refresh the state of a task's earlier PRs

## Context
A task's PR ledger (`Task.pullRequests`) records an earlier PR's state once, from `prStatusCache`, at the moment a follow-up PR replaces it (`recordPullRequestSighting`). The poller only ever reads the current `prNumber`, so a stacked PR that was still open when replaced read "open" forever in the PR popover and `dev3 task show` (h0x91b/dev-3.0#2601). Branch deletion after merge is unrelated: earlier PRs are read by number.

## Decision
`src/bun/lifecycle/earlier-pr-refresh.ts` re-reads earlier PRs with one aliased, metadata-only GraphQL request per task (`readPullRequestStates` in `src/bun/github-pr-status.ts`) and merges the answer into the fresh ledger under the tasks lock (`data.updateTaskWith`), then pushes `taskUpdated`. MERGED is never asked again; CLOSED is re-read only by a forced Refresh PR status (it can be reopened); OPEN and unknown are re-read by the background poll at most every `EARLIER_PR_REFRESH_INTERVAL_MS` (15 min) per task, failures included. Both the background poll and Refresh PR status run it detached after the task's own read, so it never eats `PR_TASK_POLL_TIMEOUT_MS` or holds the Refresh button, and its write lands after the executor's `persistPrStatus` ledger write. An answer whose URL differs from the ledger entry's is skipped and the path never rewrites a URL: the read goes to whatever repository `gh repo view` resolves now, and a same-numbered PR of another repository must not overwrite the record (a foreign MERGED would stick forever).

## Risks
The executor writes the whole ledger from the task it loaded at dispatch; a refresh landing inside that window can be overwritten and is restored on the next interval. A task whose current PR is not polled (no `prWatch` activity) gets no background refresh. After a repository rename GitHub answers with the new URL, so those earlier PRs stop refreshing rather than risk a wrong match.

## Alternatives considered
Showing "open as of <date>" without re-reading: honest but still wrong. Re-reading earlier PRs through `readTaskPullRequest`: one full CI/review query per PR, for data nothing displays. Refreshing only on demand: cheap, but the card would stay wrong until someone clicks.
