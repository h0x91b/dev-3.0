# Every packet for a browser page waits in an outbox

> Superseded in part on 2026-12-25 by `decisions/2026/12/25/finished-tasks-as-cards-in-browser.md`: a page now gets finished tasks as cards and may ask for gzip frames, so the board no longer travels whole. The queue is unchanged.

## Context

In the browser UI a board over 16 MB never settled: the socket closed with 4008, the page reconnected and asked for the
same board. A real board weighs 31.2 MB, of which 47 live tasks are 0.7 MB and 3,375 finished tasks are 30.4 MB.

## Investigation

Bun 1.4.5 accepts one message of any size (60 MB tried) into an empty send buffer. While more than `backpressureLimit`
(16 MB) waits there, every later `send` returns 0 and drops the packet, a 5-byte one included, so the next ping killed
the connection, not the board itself. `drain` fires as bytes leave, and `idleTimeout` does not fire while they do.
On a 20 Mbit/s link a synthetic 35 MB board did not open once in 60 s.

## Decision

- `src/bun/rpc-outbox.ts`: one FIFO queue per socket for every answer and push. It hands Bun the next packet only below
  1 MB of buffered bytes and goes on from `drain`. No wire change, so a page opened before the update works too.
- Over 256 MB waiting for one page, an answer is replaced by a readable error and the page stays connected.

The desktop app is untouched: its bridge does not use the outbox.

## Risks

The board still travels whole, so a slow link opens it slowly (measured: 68 MB at 20 Mbit/s takes about 32 s); before, it
never opened. The packets keep their order, so a large answer delays the small ones behind it; pushes must never
overtake the answer they follow.

## Alternatives considered

Raising `backpressureLimit` only moves the cliff. Splitting answers into chunks so small packets can interleave breaks
the order of answers and pushes and needs a new protocol for old pages. Sending less (finished tasks as cards, gzip
frames) makes the board open faster but does not protect any other large answer; it is separate work on top of this.
