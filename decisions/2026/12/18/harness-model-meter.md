# The dev3 harness shows the model a meter as a trailing, unstored message

## Context

The own-harness design note (§7, FreeHand lessons) asks to give the model a meter: turn, context and cost. Before this
change no turn carried one. The next stage will let the model manage its own context through pi's `context_edit`
entries, so the numbers need one owner that both the meter and that stage read.

## Decision

`src/bun/harness/meter.ts`:
- `readMeter(ctx)` is the seam. It counts the user messages on the session's active branch (turn), takes
  `ctx.getContextUsage()` (context tokens and window), and sums the branch's assistant `usage.cost.total` (cost; null
  when no reply is priced).
- `formatMeter` writes one line in fixed words, such as `[dev3 meter] turn 4 · context 42.1k of 400k tokens (11%) ·
  cost so far $0.123`.
- `meterExtension` registers a `context` handler on every turn (`turn.ts`, `dev3-meter`). The handler appends that line
  as a `custom` message with `display: false`. pi applies a `context` result to that one model call only, so the session
  file, the transcript and later turns never contain it. The contract suite checks this: the message counts the model
  sees stay 2 → 6 → 10 across resumed turns, each call carries exactly one meter, and its turn number grows.

## Risks

- pi sends a custom message as a user message. After a tool result, that puts a short user message last, which some
  providers might weigh. It is plainly labelled, and it is the only placement that does not break the prompt cache.
- Cost covers the active branch, compacted entries included. It is not an invoice, and a subscription model has no cost.

## Alternatives considered

- **System prompt (`before_agent_start` or `context_with_system`).** Rejected: a changing system prompt invalidates the
  prompt cache on every call, and `before_agent_start` runs once per run, so the numbers go stale over a long run.
- **A tool the model calls (`get_meter`).** Rejected: the model has to remember to ask, and it costs a round trip.
