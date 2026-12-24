# Gate the harness watchdog contract tests on the host's own counters

> Superseded in part on 2026-12-21 by `decisions/2026/12/21/slow-load-healthy-run-on-product-window.md`: the healthy `slow-load` case now runs under the product's load window; the 3-check release gate and the 12 s frozen control stay.
> Superseded in part on 2026-12-24 by `decisions/2026/12/24/harness-worker-silence-limit.md`: outside a load the product convicts at 60 s, not at two checks; the contract driver sets its own 4 s limit to keep these tests short.

## Context
Two H2a lifecycle tests in `harness-contract.test.ts` failed on CI shard 1 several times on 2026-12-20, on PRs that touched no backend code. The product timeouts are not the cause: `DEFAULT_WORKER_POLICY` allows 120 s of silence while loading code and `DEFAULT_TURN_DEADLINES` allows 10 min idle and 4 h wall. Only the tests compress them to a few seconds, and every scenario runs as its own bun process at the same moment (53 of them by now), so a 4-vCPU runner starves them for seconds.

## Investigation
The "~165 ms" in the CI report is only how long the assertion took. Each scenario result is computed once in `beforeAll`, so vitest's 3 retries reread the same result and can never pass. Fault injection reproduced both CI messages on the old tests. A 2 s pre-tool stall made the wall turn's 800 ms idle deadline fire before its tool started (`expected undefined to be 1`). An 8 s block before the extension's 7 s spin got the worker convicted (`silent for 12000 ms while loading code`). CI durations of the file rose gradually with the scenario count (median 34 s on 12-18, 41 s on 12-20), with no jump at any single merge.

## Decision
- `slow-load`: the extension blocks until the driver sees `HarnessAccountWorker.silentHeartbeatChecks >= 3`, one past the two checks that convict outside a load. It then releases the extension through a flag file. Total silence is about 3 checks, however slowly the box reached the spin. The test asserts the count it survived.
- `deadlines` wall turn: a `fake-hold` tool that outlives every deadline, idle 3 s and wall 9 s, plus an assertion that the tool ran longer than the idle deadline (`firstEventAtMs` from `observe`). If a starved box stops the test from proving its claim, it fails loudly instead of passing without proof.

## Risks
The wall turn still depends on the clock: it needs a pre-tool stall under 3 s and the tool to start within 6 s. The `deadlines` scenario takes about 6.5 s longer, but it is still shorter than `slow-load`, which sets the file's duration.

## Alternatives considered
Raising the test windows alone (rejected: it only moves the margin). Capping how many scenarios run at once, or running the timing scenarios after the startup burst (rejected for now: the file would take longer on every CI run. It is the next step if starvation still bites). Injecting a fake clock into `HarnessAccountWorker` (rejected: these are end-to-end tests through the real worker thread, where the real clock is the point).
