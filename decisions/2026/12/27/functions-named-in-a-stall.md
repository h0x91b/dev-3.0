# A stall line names the functions the thread was in

## Context
On the first Canary day of the harness process 184 of 278 stalls of 200 ms or more had no named cause. Breadcrumbs name
only what somebody wrapped, and what runs after an `await` has none. The stacks of the watchdog thread show JavaScript as
`???`. The harness process and its chat workers logged nothing about themselves.

## Decision
- `stall-functions.ts` runs the engine's own stack sampler on the thread, every 20 ms on a main thread and every 50 ms in
  a chat worker. Each tick of the loop monitor empties it; a stall line gets `functions` (innermost first), `samples` and
  `due`. Waiting shows as well as computing: `spawnSync < readsAFifo`. Few samples of those due: the process had no core.
- `loop-watch.ts` measures, without a logger, so any thread can use it. The harness process logs as `harness-loop` and
  `harness-memory` under its own pid; a chat worker's stall comes through dev3 as `harness-worker`, with its chats.
- A memory line describes its own process. With the harness process on, the app's line counts no chat workers, so
  `otherMb` is true again; their heaps are in the `harness-memory` line.
- On in Canary and dev builds; `DEV3_STALL_FUNCTIONS=1` or `0` says otherwise.

## Measured (Bun 1.4.5, macOS, load 30 to 43 on 16 cores)
Six-second runs of small jobs, four pairs: p50 0.07 to 0.10 ms and p99.9 1.7 to 8.5 ms without, 0.07 to 0.09 and 1.8 to
5.8 with. Emptying it takes 0.1 to 0.2 ms at the middle and 8 ms at worst, with a heap of 1 MB as with one of 430 MB. At the engine's own 1 ms interval the same
work took about 20 % longer, which is why the interval is set. 3097 workers ended by force while sampled: no crash.

## Risks
The sampler stops the thread for each look; on a machine without a free core that can last. It cannot be paused.

## Alternatives considered
- More breadcrumbs by hand: they name what we already suspect.
- `node:inspector` profiles in turn: each stop builds a whole profile on the thread we want free.
