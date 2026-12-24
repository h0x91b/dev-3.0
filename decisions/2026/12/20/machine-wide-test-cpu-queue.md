# One machine-wide CPU budget for local test runs

Superseded on 2026-12-24 by `decisions/2026/12/24/no-queue-between-test-runs.md`: the queue is removed; a local run is capped at 4 workers instead.

## Context

`decisions/2026/08/27/cap-total-vitest-worker-count.md` capped one `bun run test` at 9 workers on a 16-core box, but the cap was per run. Several agents share this machine, and each one runs its own suites: three concurrent `bun run test` runs meant 27 workers, and a targeted `bunx vitest run <paths>` took the vitest default of `cores - 1` (15 workers) with no cap at all. The box sat at a load average of 50+ and the user could not work.

## Decision

`test-cpu-queue.ts` holds one budget per machine (`concurrentBudget()`, 9 on 16 cores; `DEV3_TEST_CPU_BUDGET` overrides). Every local vitest process joins a queue in `/tmp/dev3-test-queue-<uid>` (`%TEMP%` on Windows) from `onTestRunStart`, which vitest awaits before it starts a worker, and takes `min(maxWorkers, files to run)` tokens. Strict FIFO: only the oldest waiter may start, and only when its tokens fit, so two waiters never both see room and a big run is not starved. Tokens go back in `onTestRunEnd`; a run that dies is dropped when its pid is gone. A local solo run now defaults to `maxWorkers = budget` instead of `cores - 1` (`resolveMaxWorkers`).

Every live entry heartbeats: a waiter touches its file on each poll, a holder on an unref'd 2 s timer. An entry untouched for 10 s is dropped even when its pid looks alive, which covers pid reuse, another uid (EPERM), and a run stopped with Ctrl-Z; a stopped run that resumes writes its entry back. After 10 min a waiter warns and starts anyway, so the queue can delay a run but never hang it. Any fs error (unwritable `/tmp`, a sandbox) warns once and the run goes ahead without the queue. The directory is created 0700 and refused if another uid owns it. Entries read from other runs are clamped to the reader's budget; the budget must be the same for every agent on the machine, so override `DEV3_TEST_CPU_BUDGET` globally or not at all.

Off on CI (`CI` set to anything but `0`/`false`/empty), with `DEV3_TEST_QUEUE=off`, and inside a run that already holds tokens (`DEV3_TEST_QUEUE_HELD`), so a vitest started by a test never waits for its own parent.

## Risks

A run waits while another agent's run holds the budget; the wait prints who holds it every 30 s. A holder that is alive and heartbeating but hung (a stuck test) holds its tokens until the waiters' 10-minute bound; `DEV3_TEST_QUEUE=off` skips the queue at once. Two entries that decide in the same instant can oversubscribe the budget briefly; they cannot deadlock.

## Alternatives considered

A single exclusive lock per run serialises a one-file check behind a two-minute suite. A smaller per-run cap without a queue still stacks when several agents run at once. Lowering the budget itself trades wall time linearly (the 2026-08-27 sweep) without fixing the stacking.
