# Run at most four harness contract scenarios at once on a developer machine

> Superseded in part on 2026-12-24 by `decisions/2026/12/24/harness-contract-runs-share-the-machine.md`: the fixed cap of four became a share that changes during the run, and CI went from three to two per core. The override and the 30-minute local limit stay.

## Context
`harness-contract.test.ts` starts every scenario as its own bun process with real workers, three per core: 48 at once on a 16-core Mac. One such run took about 58 processes and a load average of 267, and froze the dev3 app for over a minute. The machine-wide queue (`2026/12/20/machine-wide-test-cpu-queue.md`) does not help: it counts test files, so this whole file is one token and up to nine agents' runs start together.

## Investigation
Measured on a 16-core Mac shared with other agents. The same 24 short scenario runs took 12.5 to 16.4 s at 4 at once, 10.4 and 12.4 s at 8 (a third run took 39.9 s in a load spike) and 9.4 to 9.9 s at 24, while the median scenario went from about 1 s to about 4 s: more scenarios at once buy little time and make each one slower, which is what trips worker timeouts. The whole file at 8 with a load average near 300 finished 39 of 101 scenarios in the 300 s its `beforeAll` allowed, so it failed; at 8 with a load near 420 a scenario ran out of its own 60 s wait. At 4 the whole file passed in 174 s with the load average between 45 and 85; under a load near 400 it had done 88 scenarios with no failure after 10 minutes, when the run was killed from outside. Four single-file runs ran side by side that day, one queue token each.

## Decision
`resolveContractScenarios()` in `test-workers.ts`: locally a quarter of the cores, from 2 to 4, so four stacked runs start about one scenario per core. On CI it stays three per core, at least 8. `DEV3_TEST_CONTRACT_SCENARIOS` overrides both; the `DEV3_TEST_` prefix is required, because `test-isolation.ts` deletes every other `DEV3_*` variable before a test can read it. The local limit of the suite's `beforeAll` rises from 5 to 30 minutes, since a capped run on a loaded machine outlives 5; CI keeps 5.

## Risks
A hang that no scenario's own wait catches is reported after 30 minutes locally. Runs of more than four agents still add up. A machine starved by other work can still fail a scenario's own 60 s wait at any cap.

## Alternatives considered
Half the cores, at most 8: three agents would again start 24 scenarios. Counting scenarios as tokens in the machine-wide queue: it bounds the total exactly, but agents would wait for each other. Lowering CI too: needs a measurement on a runner first.
