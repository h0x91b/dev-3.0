# dev3 starts without Git, and never starts Apple's placeholder

## Context

Git was a hard requirement on every system, so a person with plain folders could not pass the first screen on Linux and Windows. On a Mac without developer tools `/usr/bin/git` exists but is Apple's placeholder: the requirement passed, and the first git call opened Apple's install window. dev3 calls git even for a folder with the git workflow off (repository check, ignored files, hook files).

## Decision

- `src/bun/git-binary.ts` says whether a real Git is there from files alone: PATH, and for `/usr/bin/git` the developer folders `xcrun` looks in. Only a "yes" is kept, so an install is seen without a restart.
- `spawn` and `spawnSync` refuse `git` without it, and `/usr/bin/sample`, the other placeholder dev3 starts by itself, to record why the app hung. `git.run()` turns that into its ordinary failed result, which its callers handle already.
- **Git stops being required only while no project uses the git workflow.** With such a project the requirements screen stays: dev3 checks worktrees for unsaved work with git, and a "no" there must never mean "nothing to lose". The list of projects unreadable counts as such a project.
- Adding a folder without Git installed opens the plain-folder dialog with the direct choice and one sentence on why Git is not offered.
- The `gh` warning needs a project whose remote's host contains `github`, read from `.git/config`, or an account chosen for the project.

## Risks

- A Mac that lost its developer tools (after a system update) and has git projects now sees the requirements screen instead of Apple's window.
- An SSH alias or a company host without `github` in it brings no warning. Project Settings still shows the state of `gh`.
- Agents and the user's shell start git themselves; dev3 cannot stop that.
- The placeholder's behaviour was not seen on a clean Mac, only its file layout.

## Alternatives considered

- **`xcode-select -p`:** safe too, but a process before every first answer, and files say the same.
- **Look for `.git` before each call:** a dozen call sites, and the next one would be forgotten.
- **Git optional for everyone:** opens boards with worktrees to checks that all answer "no".
