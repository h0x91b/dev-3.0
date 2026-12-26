# A browser page gets finished tasks as cards, and large packets gzipped

> The desktop app gets cards too since `decisions/2026/12/26/board-kept-as-one-piece-per-task.md`; only the gzip part is
> still for the browser alone.

## Context

With the outbox (`decisions/2026/12/24/remote-rpc-outbox.md`) a large board arrives in the browser UI, but whole: 68 MB at
20 Mbit/s took about 34 s. A real board weighs 31.2 MB, of which 47 live tasks are 0.7 MB and 3,375 finished tasks are
30.4 MB, and the board draws only their cards.

## Decision

- `src/shared/finished-task-cards.ts`: the browser transport asks `getTasks` for finished tasks as cards, without the
  fields the board does not draw (31.2 → 5.4 MB on the real board). Such a task carries `cardOnly`. Opening it loads
  the whole record (`useWholeTask`), a text search loads the descriptions, an extension's board view loads the board
  whole because `ctx.board` is a public API, and agent traffic asks for the moves as well.
- A page that says `?gzip=1` gets packets over 64 KB as gzip binary frames. Cloudflare's tunnel strips the WebSocket's
  own compression, so it has to be done here. A page opened before the update asks for neither and gets what it did.

The desktop app is untouched: the handler trims only for `isRemoteRpcCall()`, and its bridge has no outbox.

## Risks

A new heavy `Task` field is sent for all history until it is added to `toCard`. A surface that reads a trimmed field of
a finished task must call `useWholeTask`, or it shows it empty in the browser only. Packets behind one that is being
packed or unpacked wait for it: a push must never overtake the answer it follows.

## Alternatives considered

Gzip alone still parses and holds all history in the page. Sending history in pages still moves all of it on every open
and reconnect. Searching descriptions on the host would split the one filter engine in two.
