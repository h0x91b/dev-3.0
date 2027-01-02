# Pick up PR review threads from the PR poll

## Context
A task whose PR got review comments sat in a review column until the user noticed and typed "address the comments". The background PR poll already read `reviewThreads` for the badge's unresolved count, so it could see the threads without any new GitHub call.

## Decision
The poll query (`src/bun/github-pr-status.ts`, `THREAD_FIELDS`) now also reads each thread's id, path, line and last comment (id, url, time, author, `authorAssociation`). `src/bun/pr-review-threads.ts` decides which unresolved threads wait on the agent; `src/bun/pr-review-thread-runner.ts`, started from `reportTaskPrStatus`, wakes a hibernated task (`resumeCliAgent` with no requester, or `wakeDev3Task`) and types one `<dev3-pr-review-threads>` message into the main agent. `Task.prReviewPickup` holds the last-comment ids already told, so each comment is announced once. Global setting `resumeAgentsOnPrReviewThreads`, on by default.

- **Whose comment counts.** The agent writes as the PR author, so a last comment by the author is read as its reply, except a one-comment thread (the user's own note). Other authors must be OWNER/MEMBER/COLLABORATOR or a GitHub App: a stranger on a public repo must not be able to wake and steer an agent.
- **No comment text in the message**, same rule as `wrapPrStatusMessage`: only file, login and link. The agent reads the threads from GitHub as feedback.
- **First sight of a PR** files comments older than an hour as seen, so the update that ships this does not wake every task with an old thread. While the setting is off, threads still go into the seen list, so switching it on does not replay them.
- Only `review-by-user` / `review-by-colleague` tasks are messaged; busy, questioning, AI-reviewed and `pr-review` tasks wait or are skipped. Nothing is marked seen until a message is accepted; failures back off 10 minutes.

## Risks
The author-login heuristic cannot tell the user's later reply in their own thread from the agent's; such a reply is treated as answered. A resumed agent gets 15 s to draw its prompt before the held message is queued; a slower start is retried on a later poll. Auto-waking spends tokens without the user — that is the point, and the setting turns it off.

## Alternatives considered
A new `dev3 pr watch --until threads` kind: rejected because it only works if every agent remembers to subscribe, and hibernated tasks never would. Counting `unresolvedCount` changes: misses a resolved-plus-new pair and a reviewer replying in an existing thread. Including comment bodies: prompt injection from anyone who can comment.
