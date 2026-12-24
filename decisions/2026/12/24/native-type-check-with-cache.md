# Local lint: the native TypeScript compiler, a cache per worktree, one run at a time

## Context

`bun run lint` ran TypeScript 6.0.3 from scratch: about 80 CPU seconds and 4.2 GB each time. With 14
agents on a 16-core Mac, 12 copies ran at once and some took 25-28 minutes; some worktrees had two.

## Investigation

CPU seconds and peak memory on an M4 Max, one run at a time, ~4,200 files:

| Run | 6.0.3 | 6.0.3 + cache | 7.0.2 native + cache |
|---|---|---|---|
| Cold | 78-83 s, 4.3 GB | 69 s, 4.3 GB | 17-18 s, 4.0-4.2 GB |
| Nothing changed | 78-83 s | 11 s, 2.3 GB | 4 s, 1.7 GB |
| After a 4-commit rebase | 78-83 s | 23 s, 2.8 GB | 7 s, 2.3 GB |
| After a 26-hour rebase (430 files) | 78-83 s | 76 s, 4.3 GB | 22 s, 4.6 GB |

Both compilers were run on deliberately broken trees: 60 renamed exports, changed RPC types and 32
error codes (518 errors in 274 files), a deleted and a moved file (127 errors), and syntax errors.
Files, lines and error counts were identical. The native one offers "Did you mean" (TS2552 instead of
TS2304) more often, and points unused imports at the name rather than column 1. Cached and clean runs
printed the same text.

## Decision

- `scripts/lint-compiler.ts` picks the native 7.0.2 binary locally. CI, and a tree without the binary,
  use 6.0.3: CI stays the final judge. `CI=1 bun run lint` reproduces its check.
- The platform packages are pinned as `optionalDependencies`, not `typescript@7`: that package has the
  same `tsc` bin name as 6.0.3, and no compiler API for the code that imports `typescript`.
- 7.0.2 rather than 7.1.2: the registry mirror the maintainer uses does not serve the 7.1.2 binaries.
- The cache lives in `node_modules/.cache/dev3-lint`, so `clonePaths` seeds a new worktree when the
  main checkout has one. Validity is by file content. A run writes a copy that replaces the cache only
  when it completes.
- `scripts/lint-slot.ts`: a second lint in the same worktree shares the running one's result when the
  files are the same, otherwise replaces it. The older run stops itself and exits 1; nobody kills
  another process. Nothing is shared or queued between worktrees.
- Two checkers instead of four: the same wall time, about 20% less CPU and slightly less memory.

## Risks

- The two compilers can still disagree on code nobody has written yet; CI then fails on the PR.
- Peak memory of a cold run barely drops. It is held for seconds instead of minutes, which is the gain.

## Alternatives considered

- **Only the cache on 6.0.3.** Rejected: a large rebase costs as much as a cold run.
- **Only the native compiler.** Works, but the cache saves another 60-80% on the common run for free.
- **Share a cache between worktrees.** Rejected: it couples tasks to save about 10 CPU seconds once.
- **A machine-wide lint queue.** Rejected: tasks would wait for each other again.
