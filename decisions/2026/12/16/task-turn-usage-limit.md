# Mark usage limits from a failed turn

## Context

An account can run out of usage while a task is idle. Opening a task clears attention, even if its failed turn still needs input.

## Investigation

[Codex 0.178](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/protocol/src/error.rs) maps plan exclusions and quota failures to the same error code. Its [tests](https://github.com/openai/codex/blob/rust-v0.178.0/codex-rs/protocol/src/error_tests.rs) distinguish the usage-window message and retry suffix. Claude's StopFailure rate_limit also covers transient throttling.

## Decision

Match the usage message in codexTurnFailed or Claude rate_limit handler before notification truncation. Persist only an optional Task.usageLimit with the move to Has Questions, clearing it on a column or status change or hibernation because hibernation stops the session. A bare Claude clock can roll into tomorrow only within the five-hour session window. A stale clock otherwise looks like a day-long wait. The mark sits beside the number because the agent marker slot belongs to a separate identity line.

## Risks

Changed wording may hide the marker. Unrecognized or elapsed times leave a plain limit label until the task moves on.

## Alternatives considered

Account snapshots cannot identify a failed turn. A separate App Server connection would not observe the running terminal's turn.
