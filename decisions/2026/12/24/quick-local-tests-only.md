# Locally only `test:quick`, every other test on CI

## Context

The local gate asked for "affected suites": siblings, contract tests and CI-only files by path. Many
agents share one Mac, and on 2026-12-24 its load average reached 310 on 16 cores while CI ran every
test in 3 to 4 minutes. The maintainer decided local tests must be instant and the rest is CI's.

## Decision

- `bun run test:quick` (`scripts/test-quick.ts`) is the only test step before a push. It runs the changed
  tests and the tests named after changed files, with 2 workers. After 60 s it kills its own process group.
- CI-only files are never run by it, not even changed ones. It lists them, the changed code that has no
  test named after it, and every file it did not reach.
- Exit 2 (out of time, nothing failed) does not block a push. Exit 1 does.
- Vitest can exit 0 without a report: a worker out of memory leaves the main process nothing to wait for,
  and queued files never run. It happened in 2 of 5 whole renderer runs without a memory limit.
  `ReportGuard` in `test-tier-reporter.ts` turns that into exit 1 in every config, and every local run
  now has the 512 MiB worker limit that only `bun run test` had.

Measured on real changes at load 136 to 225: #3009 16 files in 12.6 s, #3006 44 in 35.3 s,
#3010 24 in 42.5 s, #3005 (110 changed files) stopped at 60 s after 29 of 69.

## Risks

- A test that is not named after the file it covers, or reads it as data, first fails on CI.
- `ReportGuard` cannot see a process that dies before the run starts, or one killed by a signal.
  `test:quick` compares the finished files with its list, so it notices both.

## Alternatives considered

- **`vitest --changed` or `related`.** Rejected: a shared module selects most of the suite.
- **Exit 1 when time runs out.** Rejected: under load a wide change could never be pushed.
