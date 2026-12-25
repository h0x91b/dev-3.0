# The ledger's cache keeps live records and one result per version

## Context

A coordinator's chat lives for months. Its questions and topics are derived from the whole run ledger (`runs.jsonl`), several times per action. The parsed cache was limited to 64 MB of file size for all chats, so a ledger past that was never kept and every read parsed all of it.

## Investigation

In three real coordinator ledgers 86-87 % of the lines were recovery marks of runs that were over. Only `latestRun` reads those, and only for the newest run. One answer rebuilt the questions about eleven times.

## Decision

- **`growing-jsonl.ts` never evicts the file just read, and counts the bytes of the records it keeps.** The same array comes back until the file changes, so results can be kept per array.
- **`readLedger` drops the recovery marks of older runs from memory** once a later `run-start` is there. The file keeps them.
- **`questionState` and the thread fold are kept per records array** in a `WeakMap`. They are shared, so callers never change them.
- **A new `discussions-erased` record rereads the file from the start.** The eraser rewrites lines in place, which a growing read cannot see.
- On an append, surviving records stay the same objects; after a rewrite, a cut or an erasure all of them are new. Code that keeps its place in the ledger may rely on that.

## Risks

- Each append still rebuilds questions and topics over all live records.
- A new reader of the dropped marks would find only the newest run's.

## Alternatives considered

- **A snapshot on disk:** a second source of truth with its own versions, and a second place where erased text could survive.
- **Resuming the fold from a cursor:** near-constant work per append, but a mistake loses or revives a user's question. Left for its own change.
