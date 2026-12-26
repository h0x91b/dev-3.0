# On APFS a board write clones the file and writes only its end

> The two contents are no longer compared and the source is checked once, after the clone: see
> `decisions/2026/12/26/board-kept-as-one-piece-per-task.md`.

## Context

Every board save wrote the whole `tasks.json`. On a Mac with a 31.6 MB board that was 97 % of what dev3 wrote: 6,372
saves and about 166 GB in one day. 98 % of that board is finished cards that never change again, and new cards are
appended, so most saves change something near the end.

## Decision

`writeBoard` still makes a temporary file and renames it over the board. `src/bun/clone-draft.ts` now fills that file by
cloning the board (`COPYFILE_FICLONE_FORCE`: the blocks are shared, not copied) and writing only from the first
different 64 KB block on. The result is byte for byte what a whole write gives, so no version sees a difference.

It writes the whole file, as before, unless all of this holds:

- The two contents were compared, and at least 1 MB at the start is the same.
- The file is on macOS on an APFS volume, where a file identity (device, inode, size, mtime, ctime) never repeats
  (`2026/12/24/waiting-board-changes-share-one-write.md`), and it is the one whose bytes we hold. This is asked before
  the clone and **again after it**: a file replaced in between would give us somebody else's start.
- The clone has the old length, and the finished file the new one.
- Nothing threw. A volume that cannot clone answers `ENOTSUP`; Node on macOS answers `ENOSYS`.

A retry after a failed rename is always a whole write.

200 changes on a synthetic 32.8 MB board wrote 581 MB instead of 6,593 (2.9 against 33 MB each) with the same final
content. Replaying a real day gives 11 GB instead of 166. In pairs within one process a change took 17-19 ms against
22-24.

## Risks

- **Power loss is as before.** Neither way calls `fsync`, so a rename may reach the disk before the new blocks do.
  The hourly backup is the way back, and it stays a full copy with blocks of its own.
- A change to an old card near the start still writes almost everything.
- An edit in place that keeps inode, size, mtime and ctime would be missed. APFS does not allow that, and the board cache
  already relies on it.

## Alternatives considered

- Writing only the changed card, padded with spaces to keep the offsets: 0.6 GB a day, but scattered edits fragment the
  clone and an edit took 10-19 ms after some hundred of them. The end written in one piece showed no growth in 600.
- A side file with recent changes: about 9 GB a day, but older versions would read an old board meanwhile.
- Cloned hourly backups: they would share blocks with the live file, so one damaged block would hit both.
- Linux and Windows: few of their file systems clone, and there a file identity can repeat.
