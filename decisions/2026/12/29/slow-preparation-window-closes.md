# The slow-preparation window can be closed, and names the step that is slow

## Context

`StuckPreparationPopover` blamed Full Disk Access after 60 s of "Fetching origin" and offered only "Cancel task" and the macOS setting. With a big repository both were wrong, and nothing closed it.

## Investigation

A fetch is killed after 30 s, so a preparation past 60 s was rarely fetching. `fetchOrigin` sets the stage `fetching-origin`, and nothing set it back before `git worktree add`, so the whole checkout ran under the wrong name.

## Decision

- `addTaskWorktree` and `createOpsWorktree` (`src/bun/git.ts`) report `creating-worktree` again after the fetch. The check covers both stages, or a git blocked by macOS during the checkout would no longer be noticed.
- X, Escape and "Keep waiting" close it for the task and its preparation run id: silent for every later step of that attempt, back for a new attempt or another task.
- The window opens by itself over other work, so Escape closes it only with the focus in it or nowhere and no other layer waiting for the key. A terminal or a message box keeps Escape: there it stops an agent.
- `hasFullDiskAccess` opens the system `TCC.db` without reading it. macOS allows that only with Full Disk Access and shows no prompt. With access, the window drops the hint and the settings link.

## Risks

- Closing is kept in memory: a page reload shows a still slow preparation again.
- Apple does not document the `TCC.db` check. If it stops working, the user sees the hint as before.

## Alternatives considered

- **Detect that git is alive** (CPU, bytes, progress output). `git worktree add` into a pipe says nothing useful, and sampling processes costs more than an honest text.
- **Close per step.** The same slow repository would open the window twice.
