# Harness response style travels as a conversation message, not system-prompt text

Superseded in part on 2026-12-28 by `decisions/2026/12/28/start-text-says-each-rule-once.md`: the system prompt has no UI-blocks section any more; the style message and the pinned catalog say it.

> Superseded in part on 2026-12-24 by `decisions/2026/12/24/ui-blocks-catalog-always-in-context.md`: the system prompt section no longer tells the agent to read the `dev3-ui-blocks` skill. Balanced and Rich now bring its text with them.

## Context
The user's Response style (Minimal / Balanced / Rich, `GlobalSettings.harnessResponseStyle`) tells dev3's own harness agent how much to use inline UI blocks. The protocol bodies are rendered once at module load (`renderAll`), so a per-user level needs its own injection point. It must apply from the next turn, yet never rewrite text the model has already seen in a running conversation: a changed system prompt invalidates the provider's prompt cache for the whole conversation.

## Decision
- The system prompt keeps one level-neutral section (`SKILL_INLINE_UI_BLOCKS_HARNESS`: catalog, safety limits, the `dev3-ui-blocks` skill pointer, the artifact split, and a line saying the newest `[dev3] Response style` message applies). It is identical for every level.
- The level's text (`responseStyleInstruction`, `src/shared/harness-response-style.ts`) is a pi custom message (`dev3.response-style`, `display: false`, `details.level`). `harnessTurnContext` reads the setting fresh each turn, the turn request carries it, and `responseStyleExtension` (`src/bun/harness/response-style.ts`) answers pi's `before_agent_start`. It adds the message beside the run's first message only when the newest style message in the model-visible context (`buildSessionProjection`) is missing or names another level. Missing covers the first run of a conversation and a compaction that summarised the message away, including the in-turn resume after the agent's own compact.
- "Holds the level" means the newest style message has that level **and** its exact words (`responseStyleShown`): a `context_edit` can keep the `details` and replace the text, and that counts as missing.
- pi also compacts by itself inside a run (threshold in `prepareNextTurn`, overflow retry), where no `before_agent_start` fires. A `session_compact` handler then steers the message back when the run asks the model again (`runAsksAgain`: a retry, or the branch does not end on an assistant reply). pi polls steering right after that preparation, so it reaches the very next reply. After a finished reply it sends nothing: a steer would make pi continue the run for a call that answers only the style; the next run's `before_agent_start` covers it.
- The text says it is a standing formatting preference, not a request, because the provider sees it as a user message after the prompt.
- That is the `recordMeterLimits` principle (pin what was sent, change only what comes after) at a smaller cost: the message itself is the record, so no separate custom entry is needed.
- **A reminder on every call** (added 2026-12-22): `responseStyleReminder` is one clause per level at the end of the meter line, so it costs no message of its own. `recordMeterStyle` (`meter.ts`) pins its exact text in a `dev3-meter-style` entry when it changes, and each line keeps the text pinned for it: a changed level or later wording never rewrites a sent line. It is not a field of the `dev3-context-limits` entry, because a new limits entry restarts a running or paused cleanup.
- Subagents get no style: their answer goes to the parent, not to the user. The transcript shows custom messages only for approvals, so the user never sees it as something they typed.

## Risks
- The style is a user-role message, which carries less weight than system text. In return, the newest one always comes last, so a change takes effect on its own.
- The recent-notes block still rewrites the system prompt whenever a note is added. This design does not fix that; it only avoids adding a second source of churn.
- Changing the words re-sends the style once in every live conversation (the old text no longer matches): one appended message, no cache break.
- A user steer that coincides with a mid-run compaction can push the style steer to a turn of its own (pi delivers steering one at a time), which costs one extra call.
- An unchanged level sends its full text once, and a model drifts from it over a long conversation. The meter line of every model call therefore ends with one clause naming the level and what it asks (see below).

## Alternatives considered
- **Level text in `appendSystemPrompt`, read each turn:** simplest, but every change costs one uncached prefix for the whole conversation, and it rewrites what the model already saw.
- **Pin the level at conversation start (a custom entry) and render the system prompt from it:** cache-safe, but a change would never reach a running conversation.
- **Prepend the style to the user's prompt text:** it would show in the transcript and in edits as words the user never typed.
