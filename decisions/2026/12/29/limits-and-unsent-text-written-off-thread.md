# Usage limits and unsent text are written off the main thread

Replaces "synchronously" under "Who writes" in `decisions/2026/12/27/unsent-text-on-disk.md`. Its promise stays: an answered save is on disk.

## Context

On 29 Dec 2026 the main process stood still 112 times for 202 s in all, 8.3 s at the longest, with a load of 20 to 45. The JavaScript samples in the log put about 150 s of it in the `renameSync` of the limits file of an account of Bobr, dev3's built-in agent, and 29 s in the one of a box's unsent text. The native stacks agree: one long `rename(2)`. There was no lock, no fsync and next to no CPU in it, and writing the temp file took 1 s of the 150. The limits file was written after every reply of every agent, also when no number had moved.

## Decision

- **The logic stays synchronous, only the disk work moved.** A change counts in memory at once and every read in this process sees it over the file, so revisions, conflicts and cut sends work as before and the header, the menus and Auto show a new number in the same tick. A plain switch to `await` would have let saves and sends interleave.
- **Limits** (`harness/usage-readings.ts`): a changed number is written at once if the account's file was not written in the last 5 s, else once at the end of them. The same numbers again are written at most once a minute, for their age. The file is read again before each write, because other dev3 processes write it too; of two readings of one provider the newer stands.
- **A sign-in that changes** during such a write: the reading is forgotten at once, the write is taken back when it ends, and removing an account waits for it. A file that is gone although this process wrote it was forgotten by another dev3, and is not brought back.
- **Unsent text** (`unsent-text-writer.ts`): one task's changes land one after the other, a newer change of a box replaces one not begun, and a save is answered once it is on disk. Other windows hear of it at once, in the order of the changes.
- **The end of the process** writes what has not landed on the spot (`flushUnsentTextNow`, `flushUsageReadingsNow`). A quit also waits for a save under way and 100 ms more, because a page sends what was typed meanwhile only after the answer.

Paths, formats, temp file and rename are unchanged. The interface-onboarding poll, 3.8 s of the same day in the `mkdir` of its file lock, now takes that lock with the existing `offThread` option.

## What can be lost

| | Before | Now |
|---|---|---|
| Unsent text, `kill -9` | what was typed since the last answered save: 300 ms to 1 s, plus the write | the same |
| Unsent text, quit or update | nothing dev3 had received | nothing dev3 had received |
| A changed limit number, `kill -9` | the write | up to 5 s, plus the write; the next reply brings it back |
| The age of an unchanged number, any end | nothing | up to a minute |

## Risks

- A send is answered before its words left the disk. A kill in that moment shows the message again in the box, as before, for as long as the rename takes.
- A number another process reads from the file is up to 5 s old.
- An update's restart does not wait for a page's next save, because Electrobun treats a cancelled quit as a failed update. Words typed while the page still waits for an earlier save on a stuck disk are lost then.
- Reads and the locks of other files are still synchronous.

## Alternatives considered

- A worker thread for these writes: the same memory would be needed for reads, plus a second copy of the state.
- Writing limits only on quit: a crash would lose a spent limit, and Auto would send work to that account.
