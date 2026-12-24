# A live holder renews its file lock

## Context

`withFileLock` treats a lock directory older than 10 seconds as left behind by a crash and breaks it. A live holder can
take longer: on a busy Mac one `rename` was seen to hang for 5-8 seconds every half a minute, and once for 16. The logs
of 22 December show the app breaking its own live lock of `tasks.json` twice, at 14.4 and 12.9 seconds. The holder then
finishes its write over the change of whoever came in. Since waiting board changes share one write, that would lose a
whole batch in place of one change.

## Decision

In `src/bun/file-lock.ts` the holder renews the modification time of its lock directory every quarter of the stale
threshold. A process also never breaks a lock it holds itself, which covers a frozen main thread and a sleeping Mac.
Both end 60 seconds after the lock was taken, so a holder that hangs for good still blocks nobody for good.

The on-disk form is unchanged, and older versions read the same modification time, so they respect a renewed lock too.

## Risks

- Another process can still break the lock of a process whose main thread is frozen for over 10 seconds.
- A renewal that lands after the release makes the next holder's lock look a little younger. Harmless.

## Alternatives considered

- A longer stale threshold: every real crash would block the board for longer, and older versions keep their 10 seconds.
- Checking the lock before the rename: does not help when the rename itself is what hangs.
