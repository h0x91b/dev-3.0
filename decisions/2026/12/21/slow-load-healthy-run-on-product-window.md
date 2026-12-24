# Run the healthy slow-load contract case under the product's load window

> Superseded in part on 2026-12-24 by `decisions/2026/12/24/harness-worker-silence-limit.md`: the healthy worker runs with `{ heartbeatCheckMs: 2_000, silenceLimitMs: 4_000 }`, which keeps the two-check limit outside a load that the product no longer has.

## Context
After `decisions/2026/12/20/harness-contract-watchdog-gating.md`, the healthy half of the `slow-load` scenario in `harness-contract.test.ts` still failed on CI. It failed in three Build attempts on two heads that contain that fix (2026-12-20, 22:05–22:24 UTC), every time with `silent for 12000 ms while loading code`. Vitest retries cannot help: every scenario result is computed once in `beforeAll`, and CI printed four identical FAIL lines from one run.

## Investigation
`judgeHeartbeat` (`src/bun/harness/account-worker.ts`) convicts at `ceil(loadWindowMs / heartbeatCheckMs)` silent checks during a load: 6 at 2 s / 12 s. The driver releases the block at 3, so the test passed only if the worker sent a message within the next ~3 checks (about 6 s). If it was already silent for a long time before it reached the spin, the budget left is shorter still. On a local Mac the incidental silence was small: 26 ms from the reload's `loading-code` message to the spin, 3 ms from the release to the end of the load. Injected delays in the fixture reproduced the CI result exactly: 7 s after the release gave `interrupted`, `silent for 12000 ms while loading code`, and 3 s passed. So CI must have stalled the worker for several seconds around the block. Which phase stalled, and why, could not be measured from CI logs.

## Decision
The healthy worker runs with `{ heartbeatCheckMs: 2_000 }` only, which gives it the product's `loadWindowMs` (120 s). The release gate stays at 3 silent checks, one past the limit outside a load, and its assertions are unchanged. The frozen negative control keeps the 12 s window and its 12–40 s bounds. In `contract-driver.ts` → `slow-load`.

## Risks
The 12 s boundary is now held only by the frozen control. A window that is never applied, or that is capped at 3 checks, still fails both cases: this was checked with mutants of `judgeHeartbeat`. A healthy load that stalls for more than ~114 s would still be convicted, and the case would fail loudly.

## Alternatives considered
- Warming the worker with a first turn: rejected. It helps only if the stall comes from cold-start work, which is unproven.
- Spoofing heartbeats from the fixture: rejected, because it would fake the protocol under test.
- 1 s checks inside the 12 s window: rejected, because 1 s checks already convicted a starved CI worker outside a load.
- Widening the shared window: rejected, because it lengthens the frozen control, the file's critical path.
