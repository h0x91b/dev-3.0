# Questions and topics are folded from the newest run on

## Context

`runs.jsonl` is the only source of a chat's questions, discussions and topics. Every new record made dev3 replay the whole conversation to list them again. A busy coordinator writes some 9,000 records in four days and lives for months.

## Decision

`src/bun/harness/ledger-cursor.ts` keeps the folded state as it stood before the newest `run-start` and applies only the records from there on.

- **The boundary is a run, not the last record.** A run's end still decides what its own records meant: a refused turn opened no topic, an undelivered steer was never said.
- **What reaches further back is folded from the start:** an end, a steer or returned steers of an older run, words that went back to the queue, an edit that drops questions or discussions, and question records of old dev3 versions. There is one fold function; only the state it begins with differs.
- **The state is found by record objects, not by a place in the file.** It hangs on the parsed first record of the conversation and holds the `run-start` it stops before. The reader keeps those objects while the file only grows, so a restart, an eviction or a rewritten file loses the state and the next read folds everything. No offset has to be checked, and nothing is written to disk.
- **One state per conversation.** One per run would grow with the chat's age twice over.
- **A fold copies what it changes.** Results are shared between callers and between folds. Kept entries and threads are typed `Readonly` one level deep, so their own fields change through `writable`; the type does not cover their messages or other nested objects.
- **Whose turn a topic is stays out of the state.** It depends on the running turn, on retries and on a later run that shows a crashed one is over, so a view works it out each time.

## Risks

A new record type that changes the meaning of an older run's records must be named in `reachesBack`, or the lists go wrong until the next restart. `ledger-cursor.test.ts` compares every step of random ledgers with a full replay; add the new type to its generator. An array derived from the ledger with changed earlier records (`withoutUnheardWords`) must be marked with `requireFullFold`, or it silently reuses the kept state.

Some work still grows with the chat: the first read, light passes over runs, and one pass over all topics for a view.

## Alternatives considered

- **A plain cursor over records.** Wrong, because later records change earlier ones.
- **A snapshot on disk.** It saves one parse at start and adds a format every installed version must read, and a second place where the text of removed discussions would survive.
