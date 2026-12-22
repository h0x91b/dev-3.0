# The dev3 harness shows the model a meter, re-created append-only on every call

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
  bytes, so each request is a prefix of the next. Nothing is stored: pi applies the result to that call only.
- Fixed words: `[dev3 meter] message 4 · call 12 · context 42.1k of 400k tokens (11%) · cost so far $0.123`. Context is
  the last good reply's reported usage, unknown after a compaction until a reply newer than its summary (the kept
  replies measured the old context, D2).
- Cost sums what pi records as spend (D3): replies, a tool result's own `usage` (codemode `models.*`), a subagent's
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

## Risks

- The window is the current model's for every line. Switching models changes past lines, but a model switch starts a
  fresh cache anyway. A catalog refresh that changes a window mid-session breaks the cache once.
- pi sends a custom message as a user message, so a short user message follows each tool result.
- The lines accumulate: about 30 tokens per model call, plus about 25 for the style reminder, stay in every later request, some 27k over 500 calls. They are
  cached and cheap but count toward the window; H10 is where they can be thinned.
- Anything that rewrites a message must keep its timestamp or branch the session (H8 E): a replacement with a new
  timestamp reads as an omission plus a new message, and shifts every line after it.
- The contract suite pins the property: each call's raw message list extends the previous one, within a run, across
  resumed turns and after a compaction (`meter-edges`), and ends with the meter. A retry keeps every line but the
  failed call's fresh meter, which already counts the failed attempt: one step of cache per retry.

## Alternatives considered

- **Persist the meter** as a hidden entry per call: cache-safe, but kept forever and visible to the transcript.
- **A turn-scoped system message** (`clear_at`): a beta on some models only, not exposed by pi.
- **Keep the deletion and move the cache breakpoint** in `before_provider_request`: one provider only, and thinking
  blocks are still dropped.
- **A tool the model calls (`get_meter`)**: the model has to remember to ask, and it costs a round trip.
