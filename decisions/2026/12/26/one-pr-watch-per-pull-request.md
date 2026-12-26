# One PR watch per pull request

## Context

A task's branch watch had no PR of its own: it followed whatever PR the branch had. A second `dev3 pr create` replaced the first watch, the notice said "No watch is left" while other watches ran, and a merge conflict stayed unknown for up to 45 minutes.

## Decision

A watch belongs to a PR number. When the branch gets a new PR, `upsertPrWatch` and `evaluatePrWatches` turn the older watch into one followed by number (`pinned`), which already polls, survives restarts and ends on merge or close. The "replaced" notice is gone. The last line of a notice counts every watch of the agent and names own open PRs without one. A merge says the task is not done while another own PR is open.

Three events that end no watch: left draft, merge conflict (GitHub's `mergeable`; `UNKNOWN` neither raises nor clears one), new commits. "New" means this worktree never had the commit checked out, read from its own HEAD reflog. Commit existence cannot tell: all worktrees share one object store, and a fetch brings in other people's pushes.

A dev3 Agent chat is a proven subscriber through its env proof. It has no pane, and the task's inbox was already its address.

## Risks

A coordinator that follows many PRs hears about each push, at most once a minute per PR. If that turns out noisy, make the event opt-in through `--until`.

## Alternatives considered

A list of PRs inside one watch: a new stored shape that older app versions sharing the board cannot read. `pinned` they can.
