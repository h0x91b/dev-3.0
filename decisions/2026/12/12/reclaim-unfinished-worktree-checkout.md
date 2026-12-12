# Reclaim a worktree whose `git worktree add` never finished

## Context

Cancelling a task while it was preparing left its folder behind, and every later start failed with "has uncommitted or untracked files" (video-edit task 674cb3a9, 2026-12-12). The cancel sent `kill -9` to the tracked `git worktree add` only. Its child `git reset --hard` (here running Git LFS smudge for 2831 files) kept checking out as an orphan for another 85 seconds, held the pipes open so the cancellation never settled, and left git's own `initializing` lock in place because only the killed parent lifts it.

## Investigation

Reproduced with real git (2.55): right after the kill, `git status` in the folder lists every file as a staged deletion, because git writes a new worktree's index only after the whole checkout. That is what the failure cleanup and the next starts judged, so they refused a folder dev3 itself had half-made. Once the orphan finished, the tree was clean but still locked, and the old reclaim could not clear it either: `git worktree remove --force` refuses a locked tree, `git worktree prune` skips a locked entry, and `git worktree add` then fails with "is a missing but locked worktree".

## Decision

- Cancelling a preparation kills each still-tracked process with everything under it (`killProcessTree` in `src/bun/process-tree-kill.ts`, signals via `process.kill`, ESRCH tolerated). Every git dev3 runs leads its own process group (`run` in `src/bun/git.ts` spawns it detached), so one `SIGKILL` to `-pid` takes `worktree add`, its `reset --hard` and any LFS filter at once. A tracked process that leads no group (a setup script, `cp`) falls back to a tree walk: SIGSTOP the root, find descendants in a fresh `ps` table (each read bounded to 2 s) until no new ones appear, then SIGKILL them all.
- `assertWorkspaceReclaimable` (`src/bun/git.ts`) recognises an unfinished checkout by reading the folder's `.git` file directly: its admin dir has `locked` = `initializing` and no `index`. Such a tree is judged only by what a checkout cannot have written: a non-ignored file at a path HEAD does not have, anything inside a submodule (gitlink) path, since the checkout runs with `--no-recurse-submodules`, and — when git was killed before writing HEAD, so no git command works in the folder — anything at all beside `.git`. A missing or cut-short file at a HEAD path is what a killed checkout leaves, so it does not count. The unique-commit check still applies when HEAD exists.
- `reclaimStaleWorktreeDir` lifts the `initializing` lock before removing the folder, and prunes the registration when the folder is already gone.

## Risks

- An edit someone made to a HEAD path inside a never-finished checkout is not protected. That includes the folder's own `.gitignore`: `--exclude-standard` reads it, so an edit there can hide new untracked files from the judgement. dev3 never hands such a folder to anyone (the task is back in To Do with no recorded path), and boot recovery already removed these registrations unconditionally (`recoverStaleInitializingWorktrees`).
- An orphan left by an older build that is still writing when the next start reclaims may recreate files after the delete; `git worktree add` then fails visibly, and the next start reclaims again.
- On Windows there are no process groups and no `ps`, so a cancel kills the tracked process alone (`process.kill`), not its children.

## Alternatives considered

- Spawning `kill` and `ps` for the signals, as the first version did, was rejected: a failed spawn after SIGSTOP would leave the tree frozen holding git's locks, and from inside the preparation's own context each spawn is itself registered and killed at once.
- The `ps` walk alone was rejected for git: it has a window between the snapshot and the signal, and a reused pid would take its descendants down too. The process group has neither, so the walk stays only for processes that lead no group.
- Letting the cancelled `git worktree add` finish was rejected: an LFS checkout can take minutes, and Cancel must be prompt.
- Judging the tree against a scratch index built from HEAD with `git status` was rejected: it reports cut-short files as modified, so a cancel would still refuse its own folder, and it hashes every file through the LFS clean filter.
- Treating every `initializing`-locked folder as disposable without looking was rejected, because a file a checkout could not have written is cheap to detect and is the one thing that can only be someone's work.
