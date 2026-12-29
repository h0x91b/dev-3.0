# The Worktree File Filter applies before git writes a file

## Context

The filter (git's sparse checkout) ran after a full `git worktree add`: git wrote every file, then deleted the ones left out. In a repository of 500,000 files that took 165 s against 6.5 s for the right order. The setting may come from the repository's own `.dev3/config.json`, which is not on disk yet at that moment.

## Decision

- `addWorktree` (`src/bun/git.ts`) runs `git worktree add --no-checkout --lock --reason initializing`, then `sparse-checkout set`, then `reset --hard` (what `worktree add` itself runs), lifts the lock, and runs the `post-checkout` hook with the null commit, which `--no-checkout` skips. Every way a worktree is made passes through it, `createOpsWorktree` and the conversation import included. With the filter off the command is the plain `git worktree add`, unchanged.
- The lock reason is git's own, and git writes the index last. So a start cut off anywhere looks like the unfinished checkout of `reclaim-unfinished-worktree-checkout`, and the same code clears it. `createOpsWorktree` now clears one too; it took any folder with a `.git` for a finished worktree.
- `worktreeFilterRules` (`src/bun/repo-config.ts`) is the only place that turns the setting into git's rules. It reads the worktree's two config files from the commit and keeps the cascade's order. Foreign code: both keys may still come from the branch, as before.
- `.dev3` is always kept. dev3 reads scripts from it after the checkout; under the old order it was read just before the filter deleted it, and every later read (dev server, cleanup) fell back to the main checkout.
- A reopened Operations worktree that still exists is not filtered again: that would drop a folder its agent brought back.
- The agent gets one line from `leftOutFoldersNotice` (`src/shared/left-out-folders.ts`): the session-start hook (Claude, Codex), each Bobr turn, `dev3 current`. It is asked from git each time, not stored, because `git sparse-checkout add` changes it.

## `extensions.worktreeConfig` in the shared `.git/config`

Git needs it. `git sparse-checkout set` writes it itself, and only that one line; `core.sparseCheckout` goes into the worktree's own `config.worktree`. Without the extension the switch would sit in the shared config and reach the main checkout. `repositoryformatversion` stays 0 (checked with git 2.55), so tools that check extensions only for version 1 are not affected. The main checkout only starts to read `.git/config.worktree` too, a file it does not have. dev3 leaves the line in place: removing it while a filtered worktree lives makes git there forget the filter, and merged changes in the left-out folder start to appear on disk.

## Risks

- `git hook run` sets `GIT_DIR` for the hook, as every later checkout in a linked worktree does; plain `git worktree add` does not.
- Git before 2.33 lacks `--reason`, so there the filter still follows a full checkout. Git before 2.36 lacks `git hook`, so a no-op `git checkout` runs the hook, with HEAD instead of the null commit.
- A tracked `.dev3/config.json` that is a symbolic link is not followed for this one setting.
- `git add` refuses a new file in a left-out folder until `git sparse-checkout add`. Git says so.
- A merge conflict inside a left-out folder writes the conflicted file, and staging it needs `git add --sparse`. Git says so.

## Alternatives considered

- Passing `-c core.sparseCheckout=true` to a plain `git worktree add` was rejected: git copies the rules from the main checkout's own `info/sparse-checkout`, which dev3 would have to write in the user's folder.
- A task note for the agent was rejected: it goes stale after `sparse-checkout add` and drops out after five newer notes.
