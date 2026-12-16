# Order Claude usage by reset time

## Context
Claude sessions can report different usage for the same login. Auto and the usage panel share the account dump.

## Investigation
A full five-hour window appeared nearly empty and then full again before the reset. Claude supplies the reset time but no measurement timestamp. The wrapper timestamps receipt.

## Decision
In `src/cli/commands/statusline.ts`, serialize account writes with `withFileLock`. For each active five-hour and weekly window, prefer the later reset, then the higher usage. Keep task dumps raw and use the merged reading for the dev3 segment.

## Risks
A genuine downward correction with the same reset time stays hidden until rollover. A different login reused in the same config directory can inherit the previous reading.

## Alternatives considered
Receipt order lets a stale session reopen an exhausted account. Holding a full account until wall-clock expiry misses manual resets that move the deadline forward.
