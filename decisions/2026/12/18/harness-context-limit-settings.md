# Where the dev3 harness keeps its context-limit settings, and how a turn reads them

> Superseded in part on 2026-12-22 by `decisions/2026/12/22/context-limits-in-tokens-for-every-chat.md`: limits in tokens set in a chat's model menu win over these percents.

## Context

H10c, the last slice of model-managed context. H10b added soft and hard context limits (`decisions/2026/12/18/harness-context-limits.md`), but nothing set them, so every turn ran on the 60 % / 85 % defaults. The coordinator asked for limits per account and per model, set in Settings. The Settings screen must also say when an explicit pi `reserveTokens` wins. The view should mark what the agent edited out of its own context and show what those edits freed.

## Decision

- **Storage.** The limits are kept in `dev3-context-limits.json` in the account's own dir (`readHarnessContextLimits` / `writeHarnessContextLimits` in `harness/accounts.ts`), not in `accounts.json`.
  - An older dev3 rewrites `accounts.json` from the fields it knows, so new fields there would be lost on its next rename.
  - pi never reads the new file, and it goes away with the account.
- **Reading at turn start.** The host reads the file as each turn starts (`ConversationDeps.contextLimits`), so a change applies from each task's next message. The setting travels whole as `HarnessTurnRequest.contextLimits`.
- **Resolution.** The worker resolves the setting per model with `limitsForModel`: the model's own values, then the account's, then the defaults, clamped.
  - The hard limit is pinned for every model with its own value.
  - The meter's soft limit follows `ctx.model`.
- **Units at the field.** The account's inputs read "% of context window". Each model row turns its percents into tokens of that model's window ("Warns at 70% = 140k and compacts at 85% = 170k of its 200k-token window"), using the effective point where the reserve floor moves it (`modelTokensLine`).
- **pi's own settings.** `readPiCompactionReserve` reports the account's explicit pi `reserveTokens`, globally and per model. The panel shows it read-only and disables Compact at wherever it wins. Where the reserve floor makes pi compact earlier than Compact at on a model's window, the panel says where it really acts: per override row, and as one line listing the account's other models (`effectiveOnWindow`).
- **Transcript.** It reads `context_edit` entries newest-first, as pi projects them. That gives `dropped` on a reply and `contextReplacement` on a result. pi writes the same null edit when it omits a failed attempt before a retry or in overflow recovery (`_omitRecoveryAttempt`), right after the attempt and its results; the agent's edit is committed after the newer reply that called `context_edit`. So a drop with no assistant reply between its target and itself is pi's: no marker, nothing freed (`ContextEdits`, review 2691 W1). `stopReason` cannot tell them apart: pi also omits `length` replies, and the agent may drop an aborted one.
- **Usage.** `freedTokens` is each edited entry's original rough size minus what the agent reads now, counted once per entry over the active branch.

## Risks

- A limit change no longer re-renders earlier meter lines: the session pins the limits each line used (`dev3-context-limits` entries, see `harness-context-limits`). A model switch still re-reads every line under the new window, which breaks the prompt cache once. On Anthropic models whose thinking runs in managed mode (`drop_block`), a change to an earlier meter line also drops the thinking of every reply after it, as the agent's own context edits do (`harness-model-managed-context`).
- Freed tokens use the same rough four-characters-per-token count the context tools report, so they are an estimate.
- A model an extension registers late gets no pinned hard limit (as in H10b).

## Alternatives considered

- **Fields on `accounts.json` entries:** lost on an older dev3's rewrite.
- **Writing pi's own `compaction.modelOverrides`:** it would tie dev3's percent to one window per model, and blur the user's hand-set values with ours.
- **A popover model picker reusing `HarnessModelList`:** that list needs the conversation's overlay kit. Settings uses the app's `Select` with search and typed `provider/id` instead (UX bible §7); a native select was rejected in review 2691 W2.
- **A usage section in the Session panel:** that panel is a status view, and usage is one click away on the chip and through `/usage`.
