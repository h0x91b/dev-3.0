# Runs of the harness contract suite share the machine

## Context
A fixed cap of four scenarios (`2026/12/24/harness-contract-local-scenario-cap.md`) kept a loaded Mac usable but wasted a quiet one: the file took 142 s alone where 24 at once took 56 s.

## Investigation
Whole file on a 16-core Mac shared with other agents, wall time. Alone: 4 at once 142 s, 16 at once 52 s, 24 at once 56 s, 48 at once 91 s. Three runs together: 8 each 121 s, 16 each 126 s, 24 each 155 s, and a second round at 24 failed all three runs on worker timeouts. So the machine carries about 1.5 scenarios per core in total, whoever starts them. A first version that grew with the idle cores peaked at 7 scenarios and took 112 s: other work leaves no core idle, yet a run still gains from asking for its share.

The version below took 82 s alone. Three together took 222 s, against 211 s for a fixed 8 each measured right after under the same background load; both were far from the 121 s of an hour earlier, so compare only within a pair.

On a 4-core GitHub runner, two runners in opposite orders: 4 at once 173 and 160 s, 6 at once 162 and 144 s, 8 at once 163 and 139 s, 12 at once 169 and 145 s. The cores are full at any of them.

## Decision
Locally a run starts half the cores, then every second counts the runs alive in `ps` (one parent process each) and allows itself 1.5 per core divided by that count, never under a quarter of the cores (`src/bun/harness/__tests__/fixtures/adaptive-pool.ts`). A 1-minute load above 8 per core leaves only that quarter. Nothing is stopped: finished scenarios are not replaced. The scenarios that take longest start first. CI is fixed at two per core. The numbers are in `resolveContractScenarios()` in `test-workers.ts`.

## Risks
Runs from branches older than this one do not give way. The load average lags by about a minute. Windows has no `ps`, so a run there stays at half the cores.

## Alternatives considered
A lock or queue between runs: agents would wait for each other. Idle cores as the signal: measured above, too timid. Counting scenarios instead of runs: two runs that read the count at once would both take the rest.
