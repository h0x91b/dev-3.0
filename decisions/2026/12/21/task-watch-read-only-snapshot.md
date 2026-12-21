# Task Watch is a read-only snapshot over state dev3 already holds

## Context
Coordinators create many children across projects and had to peek at terminals or re-list boards to learn which child needs them. `dev3 task watch list` answers that, and three other lanes (watch memory, wake, native tool) consume the same snapshot, so its semantics must live in one place and stay cheap enough to run on every board change.

## Investigation
Every signal already exists: `Task.origin` for lineage (`task-lineage.ts`), `isTaskAgentExited`/`isTaskDisconnected` for runtime, the in-memory prompt ledger, turn reports (`extra-agent-exit-state.ts`), the agent-request registry, `prStatusCache`/`pullRequests` from the poller, and the per-board agent message log. Several live in memory only, so they cover the time since the app started.

## Decision
`src/shared/task-watch.ts` derives conditions, order and text purely; `src/bun/task-watch-snapshot.ts` (`loadTaskWatchSnapshot`, `watchEventsFor`) gathers observations and never writes. Rules: column and runtime are separate fields; a turn is busy/idle only from evidence — the main pane's last prompt/stop hook, or for a dev3 Agent task a live run lock of any of its chats (`runLockLive`, read-only) — never from the card, which lags a crash and moves only with the primary chat, and never from a live terminal; missing observation is an info condition (`activity-unknown`), never "stalled"; a ledger prompt whose pane is gone, parked or runs another session is `stale-prompt` (info), not needs-input. Only actionable conditions become events (`{id, version}`); versions come from persisted fields or registry ids, CI/review ones from the PR head commit, never the cache time, so an unchanged poll re-raises nothing. Reports are child→parent-group log rows, subject and time only.

## Risks
In-memory signals (activity, prompts, turns, approvals) reset on app restart; the snapshot says so in `limits`. The message scan is capped at 2000 recent rows per involved board, so a report older than that reads as none. Tasks created before lineage (no `origin`) cannot be found as children.

## Alternatives considered
Peeking terminal tails or transcripts: costly, leaks content, and guesses state. Polling GitHub for fresh PR state: slow and rate-limited; the poller's cache is good enough and timestamps say how old it is. Persisting a per-child "last seen" table: a second source of truth the lifecycle does not own.
