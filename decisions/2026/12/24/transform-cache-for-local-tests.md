# Local test runs keep vitest's transformed modules on disk

## Context

A targeted test run spent most of its CPU transforming the same modules again: 8 of 12.7 CPU seconds
for `rpc-handlers.test.ts`, whose tests need under 2.

## Investigation

Vitest 4.1.6, warm cache against none, same machine, runs alternating:

| Run | CPU without | CPU with |
|---|---|---|
| `rpc-handlers.test.ts` | 12.5-12.8 s | 3.1-4.9 s |
| 6 backend files | 8.8 s | 5.3-6.5 s |
| one small renderer file | 5.3-5.7 s | 2.6-2.8 s |
| 5 heavy renderer paths | 36-41 s | 34-37 s |

The whole fast tier gains about 10%, because test bodies dominate there.

Vitest keys an entry by the module's path, content and config, not by where its imports resolve.
After `dep.ts` became `dep/index.ts`, an unchanged importer kept the old address and the run failed.

## Decision

- `test-transform-cache.ts` turns on `experimental.fsModuleCache` for local runs. CI stays without it.
- The key also covers what each relative import resolves to, through vitest's cache key hook.
- The cache is in `node_modules/.cache/dev3-vitest/<week>`. Whole past weeks are deleted, last week's is
  kept because a run may still read it. The full fast tier takes about 185 MB. Vitest itself clears it
  when the lockfile changes.

## Risks

- The option is experimental: recheck it on a vitest upgrade. `vitest --clearCache` empties it.
- Entries hold absolute paths, so worktrees cannot share them; a new worktree starts cold.
- A cold cache shifts module load times. That exposed three tests that raced, also without the cache.

## Alternatives considered

- **Vitest's default key.** Rejected: moving a file gives a false failure.
- **One cache shared by all worktrees.** Rejected: absolute paths in the key, and tasks would couple.
