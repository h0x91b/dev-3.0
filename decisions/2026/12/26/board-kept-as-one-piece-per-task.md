# The board is kept as one piece of bytes per task

## Context

At 100 dev3 Agent chats the largest item on the main thread was saving the board: 900 status changes, 4.9 s of 17.9 s of
JavaScript. A change of one task of a 33 MB `tasks.json` copied all its bytes, compared the new file with the old one,
rebuilt the CLI index and went through all tasks several times: 5-6 ms. A cold read held the thread for about 100 ms, and
one whole `getTasks` answer to the desktop window for 55-64 ms (JSON, encryption, base64).

## Decision

- **Pieces, not one buffer.** The cache in `board-file-cache.ts` holds each task as its own JSON bytes. A task that stays
  keeps its very piece, so what comes before the first changed task is known without copying or comparing anything.
  A save builds only the rest, 1 MB at a time in one reused buffer, and writes it into the clone. The file is the same
  compact JSON, at the same path, byte for byte.
- **A large board is parsed in parts** of about 1 MB, with other work in between. A part ends where a task seems to end.
  A wrong guess is harmless: two texts that are each a valid list are, joined by the comma, the same list as the whole;
  if one is not valid, the rest is parsed at once. Readers that ask for the same file meanwhile share that parse.
- **The clone is proven once, after it was made.** The file's identity never comes back on APFS, so a match then also
  covers the time before the clone. This replaces the two checks of `2026/12/25/board-writes-clone-the-file.md`.
- **Per-change passes over all tasks are skipped for a board already checked** (sidecar fields, dangling columns, dev3
  variants, the CLI index's rows): only the changed tasks are looked at. A foreign write or a moved task brings the full
  pass back.
- **The board's queue takes its lock off the main thread** (`offThread` in `file-lock.ts`). The lock is the same directory.
- **Few waits under the lock.** Each awaited disk call costs a turn of a busy main thread, so a clone's file is asked for
  its size synchronously and its close is not waited for. A synchronous `open` or `close` is no way out: the close of a
  written clone alone took up to 6 ms of the thread.
- **After 50 ms of holds that follow each other closely the process stays away from the lock for 20 ms.** Saves became so
  quick that a process writing without a pause left no gap: an older version next to it got no change through in 30 s.
- **The desktop window gets finished tasks as cards too**, as the browser does. While an extension runs, the rest of the
  board is loaded 400 tasks at a time, and `ctx.board` appears only then: an extension may read it once, when it starts.
- **A card is never saved.** Every request names a task and the fields to change, and the host changes those on its own
  copy. `writeBoard` refuses a task with `cardOnly`, and the description editor does not open for one: a finished task
  put back in To Do shows there before its texts have arrived.

Nothing is reported done before the file holds it, and no change waits for others: a crash loses only what nobody was
told is saved, as before.

## Numbers

33.5 MB, 3,450 tasks, 100 live, Mac at load 14-20, CPU of the JS thread. One change each 60 ms: median 4.6-5.1 ms
before, 0.90-0.95 after. Longest stretch of a cold read: 92-110 ms before, 5-9 after. `getTasks` to the window, packed:
median 55-64 before, 12 after (worst 77 and 23).

`bench:agents` with 100 chats, one run each, all board work and board reads in the JS profile: 7.5 s of 19.3 before,
1.8 of 15.2 after. A card showed its new status after 109 ms at worst in 95 % of cases before, 43 after. The longest
stall was 285 ms before and 117 after, but it varies by run: earlier builds of this change gave 178 and 439.

Checked with real processes on that board: 25 rounds in which two writers, every other time the second an older version,
were killed with SIGKILL at a random moment; 4 rounds with one writer killed inside its write; a full disk. No change
reported as saved was lost, no other task was touched, and a refused save left neither a changed file nor a leftover.

## Risks

- The proof that the start of the file is unchanged is now the identity of the pieces, no longer a comparison of bytes.
  Pieces are never written to, and only a file whose content was parsed or written here has them.
- A card near the start of the file still writes almost everything, in parts.
- About 1 MB is held for good as the reused buffer.

## Alternatives considered

- **Encoding and writing in a worker**: two round trips cost 0.09 ms, so the change might cost about half of what it does
  now. It needs a second path for a missing or crashed worker, which would hold the only copy of the bytes. Kept as the
  next step if 1 ms is ever too much.
- **Delaying status changes to write several together**: an estimate only: about two changes per write at 100 chats with
  a 200 ms window, so half the old cost, and every card moves later.
- **SQLite**: 0.17 ms for one row on the main thread (0.26 with `synchronous=FULL`), but a new on-disk format that older
  versions cannot read. Out of scope by the user's word.
