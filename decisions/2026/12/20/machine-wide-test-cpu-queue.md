# One machine-wide CPU budget for local test runs

## Context

`decisions/2026/08/27/cap-total-vitest-worker-count.md` capped one `bun run test` at 9 workers on a 16-core box, but the cap was per run. Several agents share this machine, and each one runs its own suites: three concurrent `bun run test` runs meant 27 workers, and a targeted `bunx vitest run <paths>` took the vitest default of `cores - 1` (15 workers) with no cap at all. The box sat at a load average of 50+ and the user could not work.

## Decision

`test-cpu-queue.ts` holds one budget per machine (`concurrentBudget()`, 9 on 16 cores; `DEV3_TEST_CPU_BUDGET` overrides). Every local vitest process joins a queue in `/tmp/dev3-test-queue-<uid>` (`%TEMP%` on Windows) from `onTestRunStart`, which vitest awaits before it starts a worker, and takes `min(maxWorkers, files to run)` tokens. Strict FIFO: only the oldest waiter may start, and only when its tokens fit, so two waiters never both see room and a big run is not starved. Tokens go back in `onTestRunEnd`; a run that dies is dropped when its pid is gone. A local solo run now defaults to `maxWorkers = budget` instead of `cores - 1` (`resolveMaxWorkers`).

Off on CI (`CI` set), with `DEV3_TEST_QUEUE=off`, and inside a run that already holds tokens (`DEV3_TEST_QUEUE_HELD`), so a vitest started by a test never waits for its own parent.

## Risks

A run waits while another agent's run holds the budget; the wait prints who holds it every 30 s. A hung holder blocks the queue until it is killed; `DEV3_TEST_QUEUE=off` is the escape. Pid reuse could keep a dead entry alive in theory; entries carry their start time for a human to judge.

## Alternatives considered

A single exclusive lock per run serialises a one-file check behind a two-minute suite. A smaller per-run cap without a queue still stacks when several agents run at once. Lowering the budget itself trades wall time linearly (the 2026-08-27 sweep) without fixing the stacking.
