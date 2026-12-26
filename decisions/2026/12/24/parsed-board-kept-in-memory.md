# The parsed board stays in memory between task changes

> The bytes are held per task since `decisions/2026/12/26/board-kept-as-one-piece-per-task.md`, which also parses a large
> board in parts. The rest stands.

## Context

Every task change read, parsed and rewrote the whole `tasks.json` under one lock. On a 31 MB board (3,409 tasks,
43 live) that capped the app at about 5 changes per second. The read cache helped readers only: mutators bypassed it
and every save dropped it. The file is shared by the app and by other installed versions, so memory is only a guess.

## Decision

`src/bun/board-file-cache.ts` owns reading and writing `tasks.json`; `data.ts` keeps the locks and the rules.

- **Proof before reuse.** Every read stats the file and needs the same device, inode, size, mtime and ctime. That is
  not enough within one filesystem clock tick: ext4 reuses a freed inode at once, so two quick writes can repeat an
  identity. Until the file is older than a tick (50 ms; 2.5 s for whole-second stamps, as on FAT) its bytes are
  compared with the bytes we hold. APFS never repeats an identity, so there the comparison is skipped
  (`waiting-board-changes-share-one-write.md`).
- **Frozen sharing.** Cached tasks are deep-frozen and every reader gets these very objects, so a change in place throws
  instead of reaching other readers or the disk. `getTask` and the update calls return a copy of the one task. (At first
  every read copied all tasks; that was 18 % of the main thread at 250 agent chats.) A changed task is stored through
  JSON, never as the caller's own object.
- **Known bytes are copied, not serialized.** `JSON.stringify` is about 3 times slower on frozen objects in JSC. A task
  whose fields are all the same references is copied from the last known file content. The file stays the same compact
  JSON, so every version reads it as before.
- **A foreign write is parsed by difference.** Only the bytes between the matching tasks at the start and at the end
  are parsed; anything unproven falls back to a full parse.
- **Read-back** after a create compares bytes, which is stricter than finding the id in a parse.

## Risks

- About 48 MB more memory for a 31 MB board: the file's bytes (33 MB) and the frozen objects (15 MB).
- Sending a whole large board to the UI costs about 3 times the CPU (57 ms instead of 16 ms), because its tasks are frozen.
  It happens when a screen opens, not per change: 40 changes with two windows open sent it 0 times.
- Code that mutates a task from `loadTasks` now throws. One-off checks with every `Task` field typed readonly listed all
  in-place edits: the launch, resume and keep-alive code, which work on a copy of their own, and test mocks. If one was
  missed, the action fails before the board is written, and `handler-code-errors.ts` logs `Action failed on a code error` with the action and the stack.
- An edit made without the lock while a change is being written is still lost, as before; that window is shorter now.

## Alternatives considered

- SQLite or one file per task: faster still, but a new on-disk format, which the user put out of scope.
- `structuredClone` per read: about 90 ms of CPU, more than the parse it saves.
- Trusting the inode, size and mtime alone: loses an update when an inode is reused within a tick.
- A content hash instead of the bytes: saves 33 MB, but is not a proof and leaves nothing to copy unchanged tasks from.
