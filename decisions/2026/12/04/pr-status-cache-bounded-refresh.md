# PR status cache: skip unchanged polls, refresh at most every 15 minutes

## Context
Every PR poll (about once a minute per task with a PR) wrote `prStatusCache` back with a fresh `cachedAt`, even when GitHub reported the same state. Each write saves the whole project's task file. On a 2808-task board these rewrites were 86-96% of all task-file saves (h0x91b/dev-3.0#2475). `cachedAt` is public: `dev3 task show --json` exposes it as `prStatus.cachedAt`.

## Decision
`persistPrStatus` (`src/bun/lifecycle/executor.ts`) skips the write when the PR number, URL, ledger and status (minus `cachedAt`) are unchanged and the saved `cachedAt` is younger than `PR_STATUS_CACHE_REFRESH_MS` (15 min, `src/bun/lifecycle/pr-status-cache.ts`). `cachedAt` now means "GitHub last confirmed this state, at most 15 minutes behind the latest poll". `samePrStatus` is the one comparison used by both this path and `reportTaskPrStatus`'s `skipUnchanged`.

## Risks
A consumer that treats `now - cachedAt` as poll freshness sees up to 15 minutes of extra age on a quiet PR. Any state change is still written on the poll that sees it.

## Alternatives considered
- Redefine `cachedAt` as "first observed" and never refresh it: cheapest, but a quietly polled PR looks hours stale to agents.
- Keep the last-checked time in memory on the actor runtime and merge it into CLI output: exact, but threads runtime state through the task JSON builder for a field nobody in the app reads.
