# The dev3 harness shows the model a meter, re-created append-only on every call

Amended 2026-12-22 by `decisions/2026/12/22/harness-context-projection-after-edits.md`: right after an edit the context on the line is an estimate for the request being made, stored in that call's stamp, beside the last confirmed reading.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/harness-meter-lines-leave-with-an-edit.md`: a context edit takes the old lines after it out of the request, so they no longer pile up past one, and the date is said again when its line goes.

Amended 2026-12-22 by `decisions/2026/12/22/harness-working-updates.md`: a line can end with a reminder to update the user, its words stored in that call's stamp.

Amended 2026-12-22: a new line tells the time instead of the cost, from a stamp stored per call; see "The stamp".

## Context

The own-harness design note (§7, FreeHand lessons) asks to give the model a meter: turn, context and cost. Before this
change no turn carried one. The next stage (H10) lets the model manage its own context through pi's `context_edit`
entries, so the numbers need one owner that both the meter and that stage read.

## Investigation

A first version appended one line from a `context` handler and let it vanish on the next call (review 2662). To a
provider that is a history edit on every call: Anthropic puts its conversation cache breakpoint on the last user block
(`pi-ai` `anthropic-messages.js`), so every tool step re-wrote the whole history and dropped earlier thinking blocks;
the Codex websocket transport lost its delta continuation the same way. Returning a changed list from `context` also
makes pi fold mid-conversation system patches (task notes) into a rebuilt head.

## Decision

`src/bun/harness/meter.ts`, registered last in `turn.ts`'s `extensionFactories`:
- `context_with_system` handler, so pi's system messages stay where they are, and every `context` handler (H10's
  pruning included) has already run.
- `withMeters` inserts, before every assistant message, the meter that call saw, and appends the fresh one. Each line is
  a pure function of the messages before it (`meterAt`) plus `meterHidden`: what the branch holds that the request
  does not show (compacted, or omitted by a `context_edit` such as pi's retry), each placed before the shown message
  that followed it on the branch, matched by role and timestamp. A line counts a hidden entry only from its place on,
  so an omission changes no earlier line (review 2662 D1). Its timestamp is the previous message's. Same input, same
  bytes, so each request is a prefix of the next. The line itself is not stored: pi applies the result to that call only.
- Fixed words: `[dev3 meter] message 4 · call 12 · context 42.1k of 400k tokens (11%) · time 14:03:22 · turn 2m14s`. Context is
  the last good reply's reported usage, unknown after a compaction until a reply newer than its summary (the kept
  replies measured the old context, D2).
- Cost, on lines sent before the stamp only, sums what pi records as spend (D3): replies, a tool result's own `usage` (codemode `models.*`), a subagent's
  `details.usage.cost` unless it ran on a subscription or unpriced (H9), and the `usage` of compaction, branch-summary
  and `usage` entries. The subagent's cost is read only from dev3's own `subagent` tool, checked by pi's
  `sourceInfo.path`, so another tool's `details` cannot inflate it (review 2665 D7). Compaction spend counts, as pi's `getUsageCostBreakdown` does; it lands in the lines after the
  compaction, so it never upsets the prefix.
- No cost for a provider the account reaches through a subscription (`isSubscriptionSignIn`, `subscriptionProviders`):
  pi's catalog carries API list prices the user does not pay. API-key accounts keep it, and so does OpenRouter, whose
  sign-in issues a pay-as-you-go key. Credentials that cannot be read show the cost rather than fail the turn. Under
  a subscription parent the meter still shows what a subagent billed `api` spent: that is real money (review 2665 D6).
- Each spend is judged by its own provider, never by the current model (review 2671 W1): a reply by its `provider`, a
  tool result, compaction or branch summary by the reply before it, a `usage` entry by its own. A model switch
  between a subscription and an API key therefore changes no past line, and `/usage` agrees.
- `meterAt` is the seam H10 reads soft and hard limits from.
- The line ends with a one-clause response-style reminder, pinned per line; see `decisions/2026/12/20/harness-response-style-as-conversation-message.md`.
  While a user profile has something to check, a second clause beside it says to check it; see `decisions/2026/12/22/shared-user-profile.md`.

## The stamp (2026-12-22)

- A clock reading and the user's presence cannot be re-created later, so `meterExtension` first appends a
  `dev3-meter-stamp` custom entry per call: the finished words, the local day, and when the turn began. A line takes
  the stamp written before its own reply (`stampAtLines`), so a new timezone, clock or wording rewrites no sent line.
- `time 14:03:22` is the machine's local time, with no offset. `YYYY-MM-DD` comes before it only on a chat's first call
  and on a new local day; a first call that failed says it again, as its line left the context.
- `turn 2m14s` counts from the start of the run, waits included, and is left out of a turn's first line (2026-12-28). A planned restart, a retry and a crash continuation go
  on with the start their turn already had (`resumedTurnStart`).
- `user away 37m` / `1h 20m`: a coordinator's primary conversation only, and only past ten minutes away; silence means here, or
  not known (changed 2026-12-28: `now` stood on nearly every line). The worker asks the host
  over the `task_watch` channel (`user-idle`), and the host answers with `getUserIdleSeconds`, what `dev3 ui state`
  prints. The call never waits longer than a second for it.
- Cost left the line: it told the model nothing it could act on. `/usage`, the turn footer and the account totals are
  computed elsewhere and did not change. An unstamped line keeps its cost, so an old chat's prefix holds.
- The stamp moves the session's leaf after a batch, where crash recovery had noted its continuation point. `turn.ts`
  notes it again after each stamp; without that, a crash while the model is thinking could not be continued.

## The short line (2026-12-28)

The user asked for the reminders at a turn's start only, whoever started it. A turn's first call has the whole line. Later calls
have `context 196k of 400k · time 13:17`, plus what needs acting on when it applies: a cleanup and its target, the limit, the
hint to delegate, the reminder to update the user. `briefLine` decides it and the call's stamp pins it (`brief`), so lines of
older builds keep their words. The whole line comes again inside a turn when the model no longer has it (a failed first call, a
compaction, a cut of lines) and after a message of the user's own, an answer or a discussion included.

## Risks

- The window is the current model's for every line. Switching models changes past lines, but a model switch starts a
  fresh cache anyway. A catalog refresh that changes a window mid-session breaks the cache once.
- pi sends a custom message as a user message, so a short user message follows each tool result.
- The lines accumulate: about 30 tokens per model call, plus about 25 for the style reminder and 15 to 25 for the stamp, stay in every later request, some 35k over 500 calls. They are
  cached and cheap but count toward the window; H10 is where they can be thinned.
- Anything that rewrites a message must keep its timestamp or branch the session (H8 E): a replacement with a new
  timestamp reads as an omission plus a new message, and shifts every line after it.
- A compaction, or a fold of the first exchange, takes the day's date out of view until the next local day.
- The user's presence is this Mac's keyboard and mouse: elsewhere it is unknown and unsaid, and someone working from a remote
  browser reads as away, as in `dev3 ui state`.
- When the agent drops a reply, the next call's line stands where that reply's stood, with its own time, so the shared
  prefix ends one short line earlier than the edit itself.
- The contract suite pins the property: each call's raw message list extends the previous one, within a run, across
  resumed turns and after a compaction (`meter-edges`), and ends with the meter. A retry keeps every line but the
  failed call's fresh meter, which already counts the failed attempt: one step of cache per retry.

## Alternatives considered

- **Persist the whole meter** per call: only the stamp needs it; the numbers re-read from the session at no cost.
- **Take the time from message timestamps**: nothing to store, but wrong after a compaction or a retry wait, rewritten by a timezone change, and silent on the user's presence.
- **A turn-scoped system message** (`clear_at`): a beta on some models only, not exposed by pi.
- **Keep the deletion and move the cache breakpoint** in `before_provider_request`: one provider only, and thinking
  blocks are still dropped.
- **A tool the model calls (`get_meter`)**: the model has to remember to ask, and it costs a round trip.
