# vm-pool test workers get an absolute memory ceiling

Extended on 2026-12-25: the 512 MiB limit applies on CI as well. Its default there (a third of 16 GB) is above V8's 4 GB heap, so no worker was ever recycled. Four PRs in one day lost the renderer shard that runs `board-perf-budget-e2e.test.tsx`: its 2,400-card board stayed in memory (2.2 GB) while the next test mounted a 1.6 GB list. The test now lets React release the first tree (105 MB left).

## Context

`bun run test` runs three vitest processes at once, and the renderer (`vmThreads`) and backend
(`vmForks`) suites recycle a worker only past `vmMemoryLimit`. Unset, vitest 4 sizes that as
`1 / maxWorkers` of the machine's **total** RAM (`getWorkerMemoryLimit` in vitest's `cli-api`
chunk), per process, and compares it with the worker's V8 `heapUsed` after each test file, so on a 12-core, 16 GB Linux box the six vm workers could each grow to
~5 GB. Lowering `DEV3_TEST_MAX_WORKERS` made it worse: fewer workers means a bigger slice each.

## Investigation

Same box, same commit, full `bun run test` inside a transient systemd unit, one run per row.
"Anon peak" is the unit's anonymous memory, sampled every second; per-suite RSS at that moment.

| `vmMemoryLimit` | Unit memory peak | Swap | Anon peak (renderer / backend) | Wall | CPU |
|---|---|---|---|---|---|
| unset (1/3 of RAM) | 10.2 GB | 1.5 GB | 10.1 GB (4.4 / 6.0) | 105 s | 494 s |
| 1 GiB | 8.0 GB | 0 | 7.7 GB (3.5 / 4.5) | 112 s | 475 s |
| 512 MiB | 5.0 GB | 0 | 4.8 GB (2.4 / 2.7) | 114 s | 486 s |
| 256 MiB | 3.7 GB | 0 | 3.6 GB (2.0 / 2.0) | 120 s | 516 s |

Unset, the run pushed the whole machine to 15.4 of 15.7 GB with 4.3 GB of swap; on a
busier session systemd-oomd killed the tmux scope running the suite (and the agent in it)
twice. All four runs were green.

## Decision

`resolveVmMemoryLimit()` in `test-workers.ts` returns `DEFAULT_VM_MEMORY_LIMIT` (`512MiB`)
only under `DEV3_TEST_CONCURRENT`, the same scope as `resolveMaxWorkers`; elsewhere it returns
`undefined` and vitest keeps its default. `DEV3_TEST_VM_MEMORY_LIMIT` overrides it anywhere, and
a value outside `<number><K|M|G with optional B or iB>` throws: vitest's `stringToBytes` reads
`1 GiB` or `abc` as no limit, `512` as bytes and `0.5` or `50%` as a share of RAM. Both
`vitest.config.ts` and `vitest.config.bun.ts` pass the result as `vmMemoryLimit`. 512 MiB halves the peak at no measurable
wall or CPU cost; 256 MiB starts paying in recycles. `src/bun/__tests__/test-workers.test.ts`
fails if a vm-pool config drops the ceiling.

## Risks

- One run per setting on a noisy desktop: the timing columns are within run-to-run noise.
- CI was never measured with a ceiling (sequential suites, one vitest each, default `maxWorkers`),
  so it keeps vitest's default; a CI ceiling would need shard wall times compared against main.
- The RSS columns above are not what vitest checks: it recycles on heap, so RSS runs higher.
- A single test file that alone needs more than 512 MiB still runs (the check happens after a
  file), but its worker is recycled right after; raise the env var if that ever thrashes.

## Alternatives considered

- Percentage limits: still scale with total RAM rather than with what the run can afford.
- Fewer workers: shrinks the worker count but grows each worker's slice by the same factor.
- Dropping the vm pools: gives back the CPU win from
  `decisions/2026/11/25/renderer-tests-on-vm-threads.md`.
