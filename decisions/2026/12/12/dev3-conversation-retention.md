# A dev3 conversation is kept until its task is deleted; doctor shows it and prunes only orphans

Superseded in part on 2026-12-25 by `decisions/2026/12/25/closed-chat-images-go-after-30-days.md`: the daily job now removes the images of a closed task's chat 30 days after it closed. The text, the ledger and the folder are still kept until the task is deleted.

## Context

A dev3 task's conversation lives in `<project data>/harness/<task id>/`: pi's session, the run ledger and the inbox. It is the only copy. A terminal task's searchable copy is a dump in its task folder, which the daily `doctor --worktrees --prune-older-than 14d` deletes along with the folder. Claude keeps its own originals for about 30 days. H4c had to decide whether dev3 conversations follow that clock.

## Investigation

Main already did most of the work:
- **Delete** removes the folder after the record (`data.ts deleteTask`).
- **Move** copies the folder, then removes the source.
- **Complete and cancel** keep the folder.
- **Search** reads the session directly (`conversation-search.ts`).
- **Doctor** scans `harness-worktrees/` for pre-S1 task folders.

The gap: a folder can outlive its record, and nothing showed it or removed it. That happens after a crash between the record delete and the `rm`, or when an older build deletes a dev3 task without knowing about the folder.

## Decision

The coordinator ruled option A: keep the folder until the task is deleted.

`collectWorktreeReport` (`src/cli/commands/doctor-worktrees.ts`) now lists every conversation folder in both storage layouts, with its size and task, as `report.conversations`.
- A folder is **orphaned** only when no project has a task with that id. A move copies before it deletes, so a crash mid-move leaves a folder that is still owned.
- Ownership is read **strictly** (`readConversationOwnership`), unlike the worktree scan's lenient `readTasks`. A projects or task file that exists but cannot be read in full (a parse error, EACCES, a record without an id, a shape a newer build wrote) makes ownership unknown: no folder anywhere is an orphan, the report names the file, and a `--prune-orphans` run exits incomplete (review 2589 B1). A worktree orphan can afford the lenient read because its unmerged branch keeps the work; a conversation folder has no second copy.
- Right before each removal, ownership is read again and the folder's age is checked: an orphan that changed within 24 h (`CONVERSATION_ORPHAN_MIN_AGE_HOURS`, newest of the folder's and its files' times) is kept (W2). This covers a task created while the report ran.
- The daily job does not even scan conversation folders (`collectWorktreeReport(deps, { conversations: true })` is doctor only).
- The report shows the total size, the share that belongs to finished tasks, and the orphans.
- Only `--prune-orphans` removes an orphan. `--prune-older-than` and the daily job never touch a conversation folder.

## Risks

- Disk use grows with every finished dev3 task until the task is deleted. Doctor makes that cost visible; nothing caps it.
- An older build that deletes a dev3 task leaves an orphan behind until someone runs `--prune-orphans`.
- A task kept only in a store this build does not know (a future layout) still looks orphaned. The strict shape check and the 24 h guard narrow that window; they cannot close it.
- One permanently broken task file blocks every orphan prune until it is fixed. That is the intended direction of failure.

## Alternatives considered

- **B: prune with the 14-day history cleanup.** It matches terminal tasks exactly, but it deletes the only copy, which loses more than a terminal task loses.
- **C: an age-and-size prune, as for shared media.** It caps disk use, but it adds another setting before anyone has measured the cost.
