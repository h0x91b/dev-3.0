# GPT-6.3 Astra's context progress counts to compaction, not to the window

> Extended on 2026-12-25 by `decisions/2026/12/25/agent-context-size-in-tokens-to-compaction.md`: the agent's meter and `context_list` measure against the same point, now on every model, as the gauges do.

> Superseded in part on 2026-12-22 by `decisions/2026/12/22/context-limits-in-tokens-for-every-chat.md`: the gauge measures against what the next turn runs with, never the last turn's record, and any model has a compaction point once the user sets token limits.

## Context

On a ChatGPT sign-in GPT-6.3 Astra has a 600k window but compacts at 400k (`chatgpt-astra-token-window`). The gauge measured against 600k: at 189k it said "69% left, 411k free", though 211k remained before the context is summarized.

## Decision

- **Denominator.** `fullAt` (`ComposerUsageMeter.tsx`) is the compaction point where one is known, else the window. The composer's pie and words, the panel's ring and figures, and the Session and Context tabs all use it, and the words say "until compaction", never "free". The 600k window and the 350k cleanup point are separate lines. Arcs still fill with what is used (`context-gauge-fills-with-used`); past the point the arc stops at 100%, the rest at 0, and the used count stays true.
- **Source.** The last turn's record wins while it is on the model's window. Before a first turn (a model switch) `listHarnessModels` carries `limits`, resolved by `familyPoints` (first `chatgptAstraPoints`; since 2026-12-24 also for Claude on a 1M window, `claude-context-limits-in-tokens`) from the same settings a turn uses. It also resolves pi's own `reserveTokens`, which a record leaves null. A test pins it to `meterLimits`.
- **Scope.** Only a listing with `limits`, so only this model: a record left by an Astra turn never reaches another model with an equally large window.

## Risks

- After a settings change, or a switch between two accounts that both run this model with different limits, the gauge keeps the last turn's point until the next turn.
- With automatic compaction off in pi's settings there is no such point: the gauge measures against the window, in the old words.

## Alternatives considered

- **Compaction for every model.** Consistent, but it changes numbers users know, and no point is recorded in tokens for other models. Left out of scope.
- **A mark at 400k on a 600k ring.** Keeps both on one scale, but the headline percent would still answer the wrong question.
- **Resolve in the renderer.** Needs a second request beside the model list, and the two could disagree.
