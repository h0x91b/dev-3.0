# A running turn's context is read from the session file after each model call, not summed in memory

Partly superseded on 2026-12-21 by `decisions/2026/12/21/harness-context-left-after-edits.md`: the read also runs when a context edit is committed, and the meter shows an estimate until the next reply.

## Context

The composer's context meter read the session's usage only when the task opened and at a turn's end, so a long turn showed the previous turn's context the whole way through. pi reports each call's usage on its `message_end`, so the host can update the view after every call (parity plan slice W1).

## Investigation

The plan was to read the file once at the turn's first call and add each later call's `usage` in memory. Two things broke it. A second call can end while that first read is still running, and the read may or may not already include it, so it could be counted twice. And `readHarnessUsage` also bills codemode calls, subagent results, branch summaries and subscription sign-ins, so an in-memory sum would have to copy that logic and would drift from `/usage`.

## Decision

`LiveUsage` (`src/bun/harness/turn-stats.ts`) calls the same `usage()` that `/usage` calls after every assistant `message_end` and after a compaction that went through. Reads never overlap: calls that end during a read get exactly one more read after it. The result goes out in the `turn-stats` push. The turn's time, calls and time waiting on an approval come from its events; its tokens and cost are the newest read minus one taken before the worker starts, so a compaction, a codemode call or a subagent counts as `/usage` counts it (review 2720 W2). An edit turn, or any read whose totals shrank (another branch or session), falls back to the reply events. `TurnStatsTracker` keeps them and `run-end.stats` stores them, after one last read. The renderer keeps one store per task (`src/mainview/harness/usage-live.ts`). A read that a push overtook is dropped there, and the store reads the file again at each turn's end.

## Risks

Each model call, and each turn's start and end, costs one walk of the session file. A very long session therefore pays tens of milliseconds every few seconds while a turn runs. A read still running when the turn ends is dropped, and the renderer's read at the end covers it.

## Alternatives considered

Summing in memory with a timestamp to rule out a call the first read already had: this keeps the race fix, but still copies the billing rules. Reading on a timer: simpler, but it shows a call's context up to a whole interval late, and it reads while nothing has changed.
