# The agent reads its context's size in tokens, against the point where the chat compacts

## Context

With compaction at 600k on a 1M window the user's panel said "272k of 600k" and the agent's meter "272k of 1.0M tokens (27%)", with "cleanup resumes at 55% (550k)". The user ruled that 1M is only the model's maximum: the agent must see 600k too, and absolute tokens without percentages, because a percentage makes it ask "of what".

The thresholds themselves were right: 550k, 100k and 600k are stored in tokens, kept as fractions of the request ceiling and multiplied back by the same number. Wrong were the total, every percentage and the free space.

## Decision

- **One total for every model.** `fullTokens` (`src/bun/harness/meter.ts`): where the chat really compacts, never above the window. By the user's own token limits, by a model family, by the 95 percent default with pi's reserve, or by the account's own pi settings. Only a chat that never compacts by itself counts to the window. The user's gauges (`fullAt`) read the same `contextPoints`, so both name one number: 600k for Claude on 1M, 300k for GPT Astra outside ChatGPT, 184k for a 200k window.
- **Tokens only.** The limits entry stores `points` (total, cleanup start, target, compaction) beside the old fractions, worked out once. Lines of words 8 and later, `context_list` and a subagent's meter name only those.
- **Shares follow the total.** What counts as progress (2 %) and as renewed growth (5 %) in a cleanup, and the budget for pinned skills (10 %, at most 16k) are taken of it. The size at which outdated system text goes stays a tenth of the window: the agent never reads it, and a smaller share only makes the provider re-read the conversation more often (three times instead of two in the `system-context` scenario).
- **Sent lines stay.** A line keeps the words version it was sent with, so an open chat's cached prefix survives the update. A changed limit counts from the next turn's entry on.
- **The request ceiling stays a ceiling.** The errors for a message or a request that is too large still name what one request may hold: that is a different number from where the chat compacts.

## Risks

- An open chat shows the agent both forms until its old lines leave the context. The newest line is always last.
- On a model without limits of its own the user's gauge now counts to the compaction point too, so its percentage left is a few points lower than before.

## Alternatives considered

- **Lower `contextWindow` itself to the compaction point.** pi, the request guard and the provider's output limit read it, and pi would compact 16k earlier.
- **Rewrite old lines too.** One full uncached read of every open chat, for lines that are already history.
