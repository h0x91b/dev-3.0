# Auto routing: a weekly-only reading has no short window

## Context

On 2026-12-11 Auto refused a Claude launch ("No subscription login has room") while two logins had weekly headroom. The router replayed on the on-disk readings returned exactly the logged `earliestResetAt`: both managed logins were last read with `rate_limits.seven_day` and no `five_hour`, and the third (the system login) is the same org as one of them, so it was a correct duplicate.

## Investigation

Claude Code's statusline frequently reports `seven_day` alone. One login's readings carried only `seven_day` for 20 hours while its weekly usage kept rising, so the absence does not prove the 5h window is idle. `classifyWindows` sorted windows by length and took the first as "short", so a lone 7d window became the short window, got the short-window stale drift (+10pp/h, cap 25) and crossed the 90% hot line: 89 → 100, 72 → 97.

## Decision

`classifyWindows` (`src/shared/account-routing.ts`) treats a lone window longer than `SHORT_WINDOW_MAX_MINUTES` (24h) as the long window with no short one. In `assess`, a missing short window counts like a rolled-over one (`resetFloor`, 10pp), still drifts while stale, is never hot, and is flagged `shortMissing` so the "only" reason does not quote an invented 5h figure. The weekly floor and pace still read the weekly window. This also covers Codex plans that report only a weekly window.

## Risks

The 10pp assumption can be optimistic for a login whose 5h window is busy but unreported; the next reading corrects it, and a measured short window still outranks it once the drift kicks in. Refusing every launch on a guess was the worse failure.

## Alternatives considered

- **Match on the `seven_day` id.** Claude-only and brittle; window lengths already exist for every source.
- **Treat the login as never-read (unknown tier).** Drops the weekly floor and pace for a login whose weekly usage is known.
- **Loosen the hot threshold or the drift.** Weakens the guard for real 5h windows to hide a classification bug.
