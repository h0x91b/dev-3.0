# Suggest hibernation when memory pressure holds

Extends `decisions/2026/11/01/inactive-task-hibernation-suggestions.md` and `decisions/2026/07/31/memory-headroom-honest-numbers.md`.

## Context

dev3 classified memory pressure but only displayed it. A 36 GB Mac had processes killed by jetsam while many tasks were live, most of them waiting. The largest process there was the system's `fseventsd`, which hibernation cannot free, so the feature must not promise that it helps.

## Investigation

Measured over 60 s on idle sessions: a waiting Claude agent uses about 300 ms of CPU, its MCP servers at most 1 ms, and none writes to disk. RSS leaves out compressed memory. `proc_pid_rusage` gives the footprint, CPU time, disk writes and start of the user's own processes without a spawn (587 of 936 processes in 6 ms), and agreed with `top` within 20% on all 77 processes above 50 MB. It answers nothing for root processes; `top` does, for about 0.8 s of CPU.

## Decision

- **One slot.** `AutoHibernateScheduler` still owns the single pending suggestion; `PressureHibernation` says when to ask, what to list and what came of it. A timer suggestion on screen is never replaced. An untouched pressure suggestion yields after 10 minutes to a due timer one, whose countdown can act for an absent user. A pressure suggestion itself never has a countdown. Beside another dev3 app it stays silent, as the timer does: idleness cannot be proven, and both apps would ask.
- **When** (`memory-pressure-gate.ts`): the OS verdict must hold, 60 s for warn and 30 s for critical, over at least three samples. Snooze is 30 minutes. Dismiss lasts until the pressure ends, and at least an hour. Only a higher level breaks either. Hibernating counts as a snooze.
- **Idle** is a claim to prove: a waiting column, one live agent pane, no dev server, ten quiet minutes, and no background work. Work (`task-work.ts`) is any process above 1 s of CPU or 1 MB written per minute, or a `sh -c` that a non-shell process started two minutes or more after its own start, which catches a job that only waits on the network. Everything else is listed unticked, with its reason.
- **Keep alive and custom columns** stay out as in `canAutoHibernate`. The dialog says how much memory they hold. Working tasks are the one difference: offered, never ticked.
- **Confirmed tasks end like a manual Hibernate**, worktree processes included, unlike the timer. The user ticked each one, and a leftover process is often what holds the memory. The actor re-checks: a task ticked as idle must still be idle.
- **Freed** is measured, not predicted: the footprint of processes that were the task's and are gone 30 to 60 s later.

## Risks

The breakdown panel still shows RSS, so its task sizes can be lower than the dialog's under pressure. A task held by a silent in-process timer looks idle. Snoozes live in memory, so an app restart under pressure can ask once more. Windows has no memory probe and never asks.

## Alternatives considered

A second dialog for pressure was rejected: two could compete. A percentage of free memory was rejected in the headroom record. `ps` %cpu was rejected: on Linux it is a lifetime average, so an old busy process looks busy for ever. Reading footprints with `top` on every tick was rejected for its cost.
