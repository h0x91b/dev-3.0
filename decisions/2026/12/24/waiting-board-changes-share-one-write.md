# Board changes that wait together share one write

> The pause between holds is now 20 ms after 50 ms of close holds, also for changes that come one by one
> (`decisions/2026/12/26/board-kept-as-one-piece-per-task.md`).

## Context

Every task change took the lock of `tasks.json`, wrote the whole file (33 MB on the largest board) and let go. With 250
dev3 Agent chats the turns start and end in bursts, so changes came faster than one lock passes (27-37 ms per hold).
Waiters poll the lock directory in random order, and some lost for the full 15 seconds: `FileLockTimeoutError`. Card
moves are tried again, so none was lost, but cards lagged by up to 20 seconds.

## Decision

`src/bun/board-change-queue.ts`. In one process, the changes of a board wait in one queue. Whoever holds the lock runs
all of them in order, each on what the one before left, and writes the file once.

- **No change is reported done before the file holds it.** If the write fails, every change of that hold fails.
- A change that throws fails alone. Its half-made edit is never seen, because tasks are frozen and arrays are copied.
- A card status that was replaced while its write waited is not written. `updateTask` asks `stillWanted` under the lock.
  Before, the old status could still land and the card jumped there and back; a queue that is always ready made that
  common.
- Every status step is kept: two moves of one card in one write leave two movements.
- The unsaved board is handed only to the changes of that hold. If the lock goes stale meanwhile (the Mac slept), whoever
  breaks it reads and writes the file, and never leaves a change in a board that somebody else is writing.
- A mutator is synchronous. One that waited for something held by the caller of an earlier change of the same write
  would never end, as that caller is answered only after the write.
- Readers outside the hold still see only the file. A crash loses what was not reported done, as before.
- Only updates of existing tasks share a write. Creating, deleting and moving a task do something after the write
  (a check, a folder removal), so they keep a hold of their own.
- A hold takes changes in for 50 ms, and 5 ms pass between two holds, so another process still gets the lock.
- A waiting change gives up after the same 15 seconds as before.

A change made on a fresh file also no longer rereads it on macOS: APFS never repeats an inode number and stamps files in
nanoseconds, so the identity taken from our own temporary file proves the content. 20,000 replacements and 20,000
one-byte edits in place gave no repeated identity. Linux and Windows keep the byte comparison for 50 ms.

## Risks

- A slow mutator delays the changes queued behind it. It held the lock just as long before.
- A write that fails now fails several changes at once.

## Alternatives considered

- A fair queue without sharing: no change starves, but the board still passes only one change per write.
- Delaying writes and answering at once: fewer writes still, but a crash would lose changes reported as done.
- Another on-disk format: out of scope.
