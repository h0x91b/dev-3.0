Short: Open tasks keep their worktree after a merge

dev3 now locks the git worktree of every open task (new ones on creation, existing ones at app start), so a `git worktree remove --force` or `git worktree prune` run from another task, typically while cleaning up after `gh pr merge --delete-branch`, is refused with a message saying the folder belongs to an open dev3 task. Completing or cancelling the task still removes the worktree and its branch as before.

Suggested by @abekila (h0x91b/dev-3.0#2552)
