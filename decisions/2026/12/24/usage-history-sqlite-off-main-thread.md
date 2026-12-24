# Usage history moves to a SQLite file that a worker updates in place

## Context

`agent-usage-history-v1.json` reached 296 MB. Every usage request parsed it and, when anything changed, serialized and rewrote all of it on the main thread. The scan also read each transcript whole, and single transcripts reach 1.2 GB. One request raised the app to a 9.8 GB peak footprint and blocked the UI.

## Decision

- **New file beside the old ones:** `agent-usage-history-v2.sqlite` in `~/.dev3.0/`, for all eight sources (`src/bun/usage-history-store.ts`). A changed record is one row written; nothing is rewritten whole. Row order is first-seen order, so cost sums add up in the same order as before.
- **Read both, prefer the new:** each v1 file is stream-parsed into v2 in one transaction, and again whenever its inode, size or mtime changes, because an older app version sharing the folder keeps writing it. On a conflict the v2 record's identity and billing win. v1 files are never written, moved or deleted by this version.
- **Worker:** the whole scan (`src/bun/agent-usage-scan.ts`) runs in `workers/agent-usage-worker.ts`, one at a time, one worker per scan. The main thread only collects inputs (roots, catalog, prices) and receives the finished report.
- **Bounded memory:** transcripts are read in 1 MB pieces, folded records are flushed every 20,000, and the report streams rows from the database.
- **Skip list on disk:** the `size:mtime` stamp of a folded transcript is committed in the same transaction as its last records. It therefore can never claim more than the history holds, and the first scan after a start is no longer cold.
- **When v2 cannot be used** (corrupt, newer schema, disk full, read-only): the file is left as it is and the scan runs against an in-memory database, v1 included.

## Sunset plan for v1

1. The release that ships v2, and at least the two minor releases after it, import v1.
2. The import code may be removed after that, and not before 2027-04-01. Every install that ran one of those releases already holds its v1 records in v2.
3. No version deletes the v1 files. Removing them stays the user's choice, and the release notes of the removing version say so.

## Risks

- An older version does not see v2. It rebuilds from its own v1 and the transcripts still on disk, so usage whose transcripts were deleted while only the new version ran is missing there. Nothing is lost for the new version.
- Until v1 is removed by hand, both files occupy disk.
- While an older version keeps rewriting v1, each rewrite costs the worker one streamed re-import: about 8 s of CPU for 296 MB.
- Transcripts over 2 GB used to fail with `ENOMEM` and were skipped. They are read now, so totals rise once by what was missing.
- The Gemini, Cursor, Copilot, OpenCode, pi and omp collectors still read one session file at a time whole, in the worker.

## Alternatives considered

- **JSONL append log:** appending is cheap, but one response arrives as several snapshots and must be deduplicated by identity, so every read needs a map of all records in memory, plus compaction.
- **JSONL split into hash shards:** bounds that map, at the price of hand-written locking, crash recovery and compaction that SQLite already provides.
- **Keep the JSON and move it to a worker:** unblocks the UI but keeps the multi-gigabyte peak, which grows with history.
- **Write both files:** keeps older versions complete, and keeps the full rewrite this change removes.
