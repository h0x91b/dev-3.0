# Harness response style travels as a conversation message, not system-prompt text

## Context
The user's Response style (Minimal / Balanced / Rich, `GlobalSettings.harnessResponseStyle`) tells dev3's own harness agent how much to use inline UI blocks. The protocol bodies are rendered once at module load (`renderAll`), so a per-user level needs its own injection point. It must apply from the next turn, yet never rewrite text the model has already seen in a running conversation: a changed system prompt invalidates the provider's prompt cache for the whole conversation.

## Decision
- The system prompt keeps one level-neutral section (`SKILL_INLINE_UI_BLOCKS_HARNESS`: catalog, safety limits, the `dev3-ui-blocks` skill pointer, the artifact split, and a line saying the newest `[dev3] Response style` message applies). It is identical for every level.
- The level's text (`responseStyleInstruction`, `src/shared/harness-response-style.ts`) is a pi custom message (`dev3.response-style`, `display: false`, `details.level`). `harnessTurnContext` reads the setting fresh each turn, the turn request carries it, and `responseStyleExtension` (`src/bun/harness/response-style.ts`) answers pi's `before_agent_start`. It adds the message beside the run's first message only when the newest style message in the model-visible context (`buildSessionProjection`) is missing or names another level. Missing covers the first run of a conversation and a compaction that summarised the message away, including the in-turn resume after the agent's own compact.
- That is the `recordMeterLimits` principle (pin what was sent, change only what comes after) at a smaller cost: the message itself is the record, so no separate custom entry is needed.
- Subagents get no style: their answer goes to the parent, not to the user. The transcript shows custom messages only for approvals, so the user never sees it as something they typed.

## Risks
- The style is a user-role message, which carries less weight than system text. In return, the newest one always comes last, so a change takes effect on its own.
- The recent-notes block still rewrites the system prompt whenever a note is added. This design does not fix that; it only avoids adding a second source of churn.
- An unchanged level sends nothing, so a model that drifts over a very long conversation is not reminded until the level changes or a compaction occurs.

## Alternatives considered
- **Level text in `appendSystemPrompt`, read each turn:** simplest, but every change costs one uncached prefix for the whole conversation, and it rewrites what the model already saw.
- **Pin the level at conversation start (a custom entry) and render the system prompt from it:** cache-safe, but a change would never reach a running conversation.
- **Prepend the style to the user's prompt text:** it would show in the transcript and in edits as words the user never typed.
