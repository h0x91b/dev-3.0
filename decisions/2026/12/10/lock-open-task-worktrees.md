# Lock open task worktrees with git's own lock

## Context

h0x91b/dev-3.0#2552: a task with Manual completion on lost its worktree right after its PR was merged with `gh pr merge --squash --delete-branch` from another task. The task stayed open, its record still named the path, but the folder was empty and `git worktree list` no longer had it.

## Investigation

No dev3 path removes an open task's worktree without also updating the task: teardown persists the terminal status, a failed preparation moves the card to To Do, the daily cleanup and `dev3 doctor --worktrees` skip open tasks, and the stale-folder reclaim runs only while a worktree is being created. The logs on the maintainer's machine back that up: every `Removing worktree` line of the last weeks belongs to a completed or cancelled task. `gh pr merge --delete-branch` cannot do it either (gh v2.97 `deleteLocalBranch` is a plain `git branch -D`). Git refuses that delete with `cannot delete branch '<b>' used by worktree at '<path>'`, and gh stops before deleting the remote branch. That error names the open task's folder, and the agent that ran the merge can then "finish" the cleanup with `git worktree remove --force <path>`. This last step is a hypothesis: it fits every symptom in the report, but the reporter's transcript was not available to check it.

## Decision

`git.createWorktree` locks the new worktree (`git worktree lock --reason "dev3: …"`, `lockTaskWorktree` in `src/bun/git.ts`). Worktrees created before this change are locked by `rehydrateTask` at app start. Git then refuses `worktree remove` and `remove --force`, and `worktree prune` skips the entry, and the lock reason tells whoever tried why. dev3's own removal paths recognise the `dev3:` reason: `removeWorktree` passes `--force --force` (or unlocks before pruning a vanished folder), and `reclaimStaleWorktreeDir` unlocks before re-creating the path. A lock with any other reason is still respected, as before.

## Risks

`git worktree remove -f -f` or a plain `rm -rf` still gets through. The lock makes accidental removal fail loudly; it does not prevent a deliberate one. Mixed versions: a dev3 build older than this one cannot tear down a locked worktree, because it passes a single `--force`. Its teardown then fails visibly and nothing is deleted. This bites a machine where a newer build and an older build run against the same `~/.dev3.0/`, because the newer build locks every open task's worktree at boot. It lasts until the older build is updated; `git worktree unlock <path>` clears a single task by hand. Nothing on disk is moved or rewritten. The lock lives only in git's own metadata (`.git/worktrees/<name>/locked`).

## Alternatives considered

Detecting the loss afterwards and re-creating the worktree (the reporter's `dev3 worktree restore` idea) is still worth doing, but it repairs damage that the lock stops from happening. Adding a "never remove another task's worktree" rule to the agent protocol would cost space in a body that has a size cap, and an agent can still ignore it. Git, by contrast, enforces the lock for every tool and every harness.
