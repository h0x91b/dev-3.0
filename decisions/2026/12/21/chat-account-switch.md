# A dev3 conversation can switch account; effort is a stepped slider

Supersedes item 7's "fixed for its life" account and the "composer account switch" rejection in
`decisions/2026/12/12/dev3-harness-is-a-launch-variant.md`, and the effort radios and read-only account of
`decisions/2026/12/18/harness-composer-settings-chip.md`.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/composer-shift-arrows-select-text.md`: Shift+↑/↓ in the message
box no longer steps the effort, it selects text.

Superseded in part on 2026-12-23 by `decisions/2026/12/23/chat-model-first-picker.md`: the account list shows only accounts that
serve the chosen model, and a switch never moves to the new account's default model (`planAccountSwitch` is gone).

Superseded in part on 2026-12-23 by `decisions/2026/12/23/dev3-auto-account-by-usage.md`: a dev3 account resolves a stored
model with `modelOnAccount`, not `sameModelOn`: only between ChatGPT's two keys, and only onto a subscription.

## 1. Context

The user asked to drop the per-task account lock for native chats: switch between every signed-in account and any
model it offers, mid-conversation, without a new chat or losing history, draft or attachments. The 2026-12-12 lock was
policy and UI only: `Task.accountId` and `HarnessChat.accountId` already store a choice per conversation.

## 2. Investigation

pi drops thinking blocks and signatures from a reply written by another **model** (`pi-ai` `transformMessages`,
`isSameModel` = provider + api + model). It knows nothing about accounts, so a reply from another account of the same
model would replay reasoning signed or encrypted for that account (OpenAI Responses encrypted reasoning, Anthropic and
Gemini signatures). Retries reused whatever the composer said by then, and an automatic retry was cancelled by any
choice change.

## 3. Decision

- `setHarnessAccount` (`HarnessConversations.setAccount`) stores account, model and effort in one write and refuses a
  signed-out or unknown account and a model that account does not list. The renderer lists the target's models first
  (`planAccountSwitch`): the model stays when listed, else that account's default runs; the effort is clamped like pi
  (`clampEffort`, now in `shared/harness-conversation.ts`). The popover says what changed.
- "Listed" means `sameModelOn`: the exact provider and id, else the one entry with that id under another provider key
  (ChatGPT `openai` vs Codex `openai-codex`, measured 2026-12-22: the exact-match plan dropped the model and a chat's
  save dropped `configId`, so B ran with A's key and pi refused it). The turn resolves a stored pick the same way, a pick
  the account lacks still goes as stored and fails, never another model. `sendHarnessMessage` waits for choice edits
  already sent (`afterChoices`), and the composer holds Send until an account switch in flight is stored.
- Each `run-start` records its `route` (account, resolved model, effort). A retry, manual or automatic, runs on its
  run's route (`retryRoute`) and is refused, never rerouted, when that account cannot run. `canRetry` no longer cancels
  an automatic retry over a newer choice. The turn's stats bill the route's account.
- The route and the checkpoint binding come from one `runRoute`: account, model and effort only. The composer's
  `effortDefaults` are display data. Binding them would make every planned resume or crash continuation rebuilt from
  the route fail verification (the planned-restart driver's `batch` scenario caught it). A planned resume whose chat
  moved to another account is held for review before any worker starts.
- A switch appends a ledger `account` record. `accountReplayBoundary` gives the time before which replies may be another
  account's; `accountReplayContext` (`harness/account-replay.ts`) strips their thinking blocks and signatures on every
  model call, exactly as pi does for another model. Runs without a route count as the account the first switch left.
- The worker adds no sign-in check of its own to the main turn: pi's preflight already refuses a keyless provider, and an
  earlier check would run before pi's input hooks and break the edit-restore contract (review 2683 W1, D2).
- The transcript marks where the account changed (`runAccounts`, `accountDividers`).
- Effort is one `role="slider"` over the model's own levels, lowest to highest, ends labelled; Default is a Reset beside
  the title and shows no thumb, only a mark where Default runs. Steps from Default start at that level: the account's
  `modelThinkingLevels` / `defaultThinkingLevel` (sent as `choice.effortDefaults`), else pi's medium, clamped like pi.
- Effort has no key of its own in the message box: the slider and `/thinking` are the ways in. Shift+↑/↓ stepped it for
  one day and was removed on the user's request (see the note at the top); edit-last stays on ⌥⇧↑.
  `usePendingEffort` makes the slider's newest pick lead the RPC-saved level, so held keys never step from a stale one.
- The levels are pi's own (`getSupportedThinkingLevels`), never trimmed or invented: GPT-6.3 Astra takes minimal…max
  and sends minimal as `low`, as pi maps it. The contract suite reads them off the real catalog and the wire.
  The bun side applies one task's model, effort and account edits one at a time in arrival order (`inChoiceOrder`):
  parallel read-modify-writes were measured storing an older pick than the last one sent.

## 4. Risks

- Stripping reasoning costs older turns' reasoning continuity and one prompt-cache miss after a switch.
- `/usage` prices the whole session by the current account's subscriptions; per-turn stats are exact.
- An older build that opens a switched conversation does not strip and may replay the other account's reasoning.

## 5. Alternatives considered

- **Start a new chat to change account**: rejected by the user (history and draft must stay).
- **Strip only on same-model switches**: rejected; pi already strips otherwise, and A→B→A without sends needs the routes.
- **Keep the radios, add a slider only past four levels**: two controls for one setting.
