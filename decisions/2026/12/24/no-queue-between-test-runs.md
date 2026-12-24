# Test runs never wait for each other; one run is capped at four workers

## Context

The machine-wide test queue made every local vitest run wait until its workers fitted one shared
budget. On 2026-12-24 two targeted runs that needed under 4 CPU seconds waited 81 and 182 seconds.
The maintainer forbids queues and locks between tasks.

## Investigation

The queue reserved tokens by worker count, not by CPU used: a run that held 6 tokens for 62 s used
0.7 cores. The same three renderer files on a loaded 16-core Mac:

| Workers | Wall | CPU |
|---|---|---|
| 1 | 26.1 s, two files failed | 11.8 s |
| 2 | 12.2 s | 14.1 s |
| 4 | 8.4 s | 13.2 s |
| 9 | 7.4 s | 12.5 s |

## Decision

`test-cpu-queue.ts` is gone. `resolveMaxWorkers` in `test-workers.ts` gives a local run by path at most
4 workers, fewer on a machine with fewer cores. `DEV3_TEST_MAX_WORKERS` still overrides. CI keeps the
vitest default, and `bun run test` keeps its split of 9.

Interim gate, until the slow files are rewritten: locally run lint, the changed file's own tests,
siblings and contract tests; a file over 5 s is CI's unless the change is in its area, and the agent
names what it skipped (`AGENTS.md`, "Verification gates").

## Risks

Nothing bounds the total when many agents test at once: 14 runs may start 56 workers. The protection is
that each run is short, so heavy work must leave the fast tier rather than wait in line.

## Alternatives considered

- **Reserve measured CPU instead of workers.** Rejected: short runs would still wait for long ones.
- **A budget per worktree.** Rejected: one worktree rarely runs two suites at once.
- **Lower the cap to 2.** Rejected: it saves no CPU and takes about 45% longer.
