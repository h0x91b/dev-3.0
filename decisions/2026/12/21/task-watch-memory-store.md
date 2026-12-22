# Task Watch memory: one file per watching task, field-level ops under a lock

Superseded in part on 2026-12-22 by `decisions/2026/12/22/coordinator-obligations-digest.md`: memory also keeps `dependsOn`, and past 200 targets the memos of closed tasks go first, whatever they hold.

## Context
Coordinators lose track of what they asked delegated tasks to do, when to look again and which events they already saw: the conversation compacts, the agent is handed off or the app restarts. Task Watch (lanes <seq:3102> snapshot, <seq:3103> memory, <seq:3104> wake, <seq:3105> native tool) needs durable, compact, parent-scoped memory that is not another task list.

## Decision
- `~/.dev3.0/task-watch/<parentTaskId>.json` (`src/bun/task-watch-memory.ts`): a new path, so older versions never read it and nothing existing is renamed or rewritten. Targets are keyed by `projectId:taskId` UUIDs, never seq. Unknown fields are carried through a rewrite, so a newer writer's data survives an older one.
- Every write is one op (`follow`, `set`, `snooze`, `ack`, …) re-applied by the pure `applyWatchMemoryOp` (`src/shared/task-watch-memory.ts`) to the file as it is on disk inside `withFileLock`, so concurrent writers editing different fields never lose each other's update. A no-op (repeated ack) does not write or bump `rev`.
- Reading (`overlayWatchMemory`, `show`) never writes; only `ack` changes acknowledgment, and an ack matches one exact version, so acking version A never hides version B.
- Every snooze ends on the first new or re-versioned actionable event; a time is optional. A timed snooze that ran out stays recorded (`snoozeEndedAt`) until the next snooze, unsnooze or ack, so the end is visible.
- At 200 targets only ack-only records are evicted; anything carrying a follow, memo, hold, next check or snooze makes the write fail with a `forget` hint. A file that does not parse is never overwritten.
- Text is a memo: ≤ 280 chars, one line, framed as a note in every output. Nothing in dev3 acts on it.
- One host API (`src/bun/task-watch-memory-service.ts`) serves the socket and the native tool; `onWatchMemoryChanged` lets the wake lane re-arm without polling.
- Only the parent writes its memory: the CLI signs writes with its worktree's task (`sourceTaskId`), the service refuses a write whose requester is another task. Reads of another parent's memory are allowed.
- `taskWatch.snapshot` reads memory for the parent `loadTaskWatchSnapshot` resolved (`watchMemory` callback), adds followed tasks, hides muted ones unless `--all`, and `annotateWatchSnapshot` overlays `item.memory`, re-counting and re-sorting by `needsAttention` (unacked-and-not-snoozed, or next check due).

## Risks
The writer check trusts `sourceTaskId` like every other dev3 socket call: a process on the machine can still forge it. Memory of a parent that is completed stays on disk (a few KB); there is no cleanup yet. Events come from the snapshot lane; if it changes an event id scheme, old acks simply stop matching (the event shows as unacknowledged again), which errs on the side of showing.

## Alternatives considered
Fields on `Task` in `tasks.json`: every watch edit would contend on the busiest file and leak parent-private memory into the child's record. One global file: one lock for every coordinator. Storing seq refs: seq collides across projects and is re-minted for variants.
