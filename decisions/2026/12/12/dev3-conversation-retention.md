# A dev3 conversation is kept until its task is deleted; doctor shows it and prunes only orphans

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
- The report shows the total size, the share that belongs to finished tasks, and the orphans.
- Only `--prune-orphans` removes an orphan. `--prune-older-than` and the daily job never touch a conversation folder.

## Risks

- Disk use grows with every finished dev3 task until the task is deleted. Doctor makes that cost visible; nothing caps it.
- An older build that deletes a dev3 task leaves an orphan behind until someone runs `--prune-orphans`.

## Alternatives considered

- **B: prune with the 14-day history cleanup.** It matches terminal tasks exactly, but it deletes the only copy, which loses more than a terminal task loses.
- **C: an age-and-size prune, as for shared media.** It caps disk use, but it adds another setting before anyone has measured the cost.
