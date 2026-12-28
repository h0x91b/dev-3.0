# Old meter lines leave the request with a context edit, and only then

Extended on 2026-12-22 by `decisions/2026/12/22/superseded-system-text-leaves-the-request.md`: superseded system text goes with the same edit, pinned in the same stamp.

Extended on 2026-12-28: a pause that outlived the provider's cache (`cacheRanOut`: over an hour on Anthropic, a day elsewhere) takes every old line out too, since all of it is read anew anyway. It is pinned as `cut` from the chat's first entry. Models that withhold earlier thinking after an edit (`dropsReasoningAfterEdit`) are left out: there the cut would cost thinking. Shorter Anthropic caches (5 minutes) are not used as the limit: a cut inside a live hour cache would re-write it.

## Context

Each model call leaves its meter line in every later request. In one long chat `context_list` counted about 13,200 tokens of them out of 214k, all "fixed". Taking them out on any call would re-send the conversation; a `context_edit` or `context_fold` already does that for everything after the earliest entry it changes.

## Investigation

The lines are not session entries: `withMeters` renders them on every call from the branch, so leaving one out is a rendering decision that must come out the same on every later call, in a retry and after a restart. Besides the context tools (and the skill eviction in their batch), only pi writes `context_edit` entries: it omits a failed attempt, which is the newest entry and breaks nothing.

## Decision

- `src/bun/harness/meter-cut.ts`. `editedSinceRequest` finds, on the first call after a batch, the earliest entry of the last request whose content really changed. A queued, refused or identical edit, a failed attempt and an entry a compaction already took are none.
- That call's stamp keeps `cut: { from, tokens }`. `cutReplies` leaves out each line between `from` and that stamp, on this and every later request. The line before a dropped reply already went with it.
- Lines before the edit stay: removing them would move the cache break. An edit an older build sent has no `cut`, so upgrading rewrites nothing.
- Lines are left out by the reply they stand before, never by their words. A quoted meter line, a board event or a tool's output cannot match.
- `toldDay` says the date again when the line that said it is gone. Time, limits, cleanup and style are on each line already.
- The projection takes off each line the last reading counted, once: not again with a reply dropped later. `context_list` counts the lines after the earliest clearable entry as clearable. `readHarnessUsage` adds the stamp's `cut.tokens` to `contextFreed`, and the `dev3_meter_cut` event makes the host read it at once.

## Measured

`meter-cut` contract scenario, `fake-measured` provider, same script on `main` and on this change, about 75 tokens a line:

| Request after | Before | Now | Lines | Unchanged prefix |
|---|---|---|---|---|
| two edits in one step | 12,990 | 11,229 (-1,761) | 39 → 15 | 29 messages, both |
| a topic fold with a kept message | 14,651 | 13,830 (-821) | 24 → 13 | 23 messages, both |
| an edit, then a failed request and its retry | 17,342 | 16,092 (-1,250) | 34 → 17 | up to the same edited result |

## Risks

- An edit late in a long chat frees few lines: those before it stay until an edit starts earlier. The amount depends on where the batch starts, so 13,200 is a ceiling, not a promise.
- A tool's "~N tokens to free" counts its own edits only; the next meter line has the whole.
- A build from before this ignores `cut` and sends the lines again: one more cache break if it opens the chat.
- Compaction is unchanged: the lines of the replies it keeps stay.

## Alternatives considered

- **Keep only the last N lines on every call:** a cache break per call.
- **Work the cut out from the `context_edit` entries alone, with nothing stored:** every chat that was ever edited would lose lines on its first call after the upgrade, an ordinary one.
- **A marker entry in the edit's batch:** says nothing about whether a request carrying the edit was made, and is one more entry to keep in step with the stamp.
- **Shorter lines:** still pile up, and the words are what the agent acts on.
