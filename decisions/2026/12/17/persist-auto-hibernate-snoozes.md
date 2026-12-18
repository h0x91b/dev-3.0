# Persist auto-hibernate snoozes across restarts

## Context

"Not now" on an auto-hibernate suggestion was kept only in the scheduler's memory. The tmux activity the scheduler reads survives an app restart, so every update brought the suggestion back 30 seconds after launch, however recently the user had dismissed it.

## Decision

Snoozes are stored in a new file, `~/.dev3.0/auto-hibernate-snoozes.json` (`auto-hibernate-snoozes.ts`), and nothing else on disk changes. The scheduler loads it lazily before the first use and retries on the next tick if the load fails, and makes no suggestion until it succeeds. Each response and each change found by a check writes the whole map once, through an ordered chain; a "Not now" answer returns only after the write. Duration and reset rules are unchanged, and pending batches stay in memory.

## Risks

Two app instances would overwrite each other's file. This is acceptable because suggestions are disabled while a peer instance runs (`readAutoHibernateOutputAt` returns null when peers exist). A crash between the answer and the write loses at most the snoozes of that answer.

## Alternatives considered

A field on `Task` in `tasks.json` was rejected: that file is shared with older app versions. A read-merge-write cycle on each save was not needed given the peer gating above.
