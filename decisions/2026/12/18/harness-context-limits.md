# Soft and hard context limits for the dev3 harness agent, and its own compact

Superseded in part on 2026-12-22 by `decisions/2026/12/22/harness-agent-cannot-compact.md`: "The model's own compact" below is gone. The soft and hard limits stay.

Superseded in part on 2026-12-20 by `decisions/2026/12/20/harness-soft-limit-words-every-line.md`: the soft-limit words now repeat on every line at or above the limit, with directive wording; lines pinned by an older build keep the crossing-only rule below. Also on 2026-12-20, `decisions/2026/12/20/harness-resume-after-own-compact.md`: after the model's own compact the turn resumes the agent instead of ending. On 2026-12-21, `decisions/2026/12/21/harness-context-80-40-95.md`: the defaults are 80 % / 95 %, with the reserve floor below kept.

## Context

H10b, the second slice of model-managed context (H10a: `harness-model-managed-context`). The agent should learn that its context is filling while it can still act (soft limit), pi should compact before the window overflows (hard limit), and the agent should be able to ask for a compaction itself. The coordinator's rulings were: defaults of 60 % and 85 %; the hard limit always above the soft one; at most one model-initiated compaction per user turn; and soft-limit words that are a pure function of the messages before them.

## Investigation

pi 1.7.0 checks its compaction threshold both mid-loop and after the run. Mid-loop it runs `_compactBeforeNextAssistantResponse` before each response; after the run it runs `_checkCompaction`. The threshold is `contextTokens > window - reserveTokens`, read per model through `compaction.modelOverrides["provider/id"]` (`SettingsManager.getCompactionTokenSetting`). `reserveTokens` feeds only that trigger, never the summary request. `ctx.compact()` is fire-and-forget, and `AgentSession.compact` aborts the active run before it summarises. Called from an `agent_before_settle` handler, it therefore ends a run that was settling anyway, and the summary follows.

## Decision

- `src/shared/harness-context-limits.ts`:
  - `contextLimits` clamps soft into [0.1, 0.9] and hard into [soft + 0.05, 0.95], defaulting to 0.7 and 0.85 (the soft default was 0.6 until the user raised it on 2026-12-19);
  - `reserveTokensFor` turns the hard fraction into pi's `reserveTokens`, never below pi's default reserve of 16,384 tokens (capped at a quarter of a small window), so a full request still has room for its reply.
- Model families listed with very different windows get built-in limits in tokens instead, on windows larger than their hard limit, which win over the account's values there (GPT Astra on 1.05M: `gpt-astra-token-context-limits`).
- `HarnessTurnRequest.contextLimits` carries the limits; Settings sets them per account and model (`harness-context-limit-settings`). A subagent copies them.
- **Hard limit.** `turn.ts` pins `compaction.modelOverrides` for every model of the account (`hardLimitOverrides`), so pi's own auto-compaction fires past the hard limit whichever model runs. A `reserveTokens` that the account's own pi settings set explicitly wins, globally or for one model; it is an escape hatch for whoever edits that file by hand.
- **Soft limit.** `withMeters` adds fixed words to the meter line whose context first reaches the soft limit. "First" is read from the previous meter line, so the words depend only on what precedes them and nothing is stored. They come back after the context has fallen below the limit, a compaction included. The limits a line uses are pinned in the session: before each prompt the turn appends a `dev3-context-limits` custom entry (never sent to the model) when they differ from the newest one (`recordMeterLimits`), and each line uses the newest entry before it (`limitsAtLines`). The first entry on a branch also keeps what the lines before it were written with (`before`, from `PRE_RECORD_CONTEXT_LIMITS`, the old 0.6 default), so a changed setting or default rewrites no line already sent and the prompt cache holds; only the next turn's lines change. Subagents get no words, since they have no context tools. The words name where pi compacts only when dev3's hard limit is what pi uses (`compactsAt`): not when the account's pi settings turn compaction off or set their own `reserveTokens`. On a window under about 109k tokens the 16,384-token floor moves pi's real compaction point below the stated hard limit, so `meterLimits` reports the effective point (`effectiveHard`, `limitsOnWindow`) and keeps the soft limit 5 points below it: 85 % on a 64k window acts at 75 % and warns at 70 %.
- **The model's own compact.** `compact-tool.ts` provides a `compact` tool, ungated by source. Its first call records a request; a second call in the same turn is refused. At `agent_before_settle` it calls `ctx.compact`, and the turn waits for that compaction to end before it reports. It skips the request when pi already compacted after it (`session_compact`), and waits while messages are pending. A request that never ran (the run parked, asked, stopped or failed first), was stopped, or failed is stored as a `dev3.compact-notice` custom message as the turn ends, so the next turn is told. pi's own `abort()` stops a running compaction.
- **Contract scenario `context-limits`** uses a 100-token-window provider. It proves:
  - the words appear on the crossing lines only, and every earlier line stays byte-identical;
  - there are no words under the defaults;
  - pi compacts past a low hard limit and not under the default one;
  - the model's compact runs once with its instructions, before the turn returns.

## Risks

- The soft words appear on every crossing, so a context that hovers around the limit repeats them. In real sessions the context grows mostly monotonically.
- Models an extension registers after load get no override, so they keep pi's default threshold.
- With the escape hatch, a stray `reserveTokens` in an account's pi settings silently beats dev3's limit. H10c's Settings has to show or settle that.
- The model's `compact` runs only when its run settles. To free space mid-loop it has `context_edit`, and pi's hard limit still fires mid-loop.
- The context figure after a `context_edit` lags by one call, as H10a notes, so the words can come one call late.
- An account that set only a hard limit below 0.75 now has it clamped to 0.75 by the 0.7 soft default; Settings always saves both values, so only a hand-edited file can hit this.
- An edit that branches from before a session's first limits entry re-derives `before` from the current settings, so a setting changed in between rewrites that prefix once. It needs an edit of the very message sent right after the upgrade.
- `before` is also read from the current settings, not from the ones the old lines were written with. So a session from an older build whose account limits changed between its last old-build turn and its first new-build turn gets one prefix rewrite. This happens once per such session and cannot be avoided: those lines carry no record.
- A single `before` cannot match what each model saw of an older build's session (review 2697 round-3 N1). The old build rendered every line with the limits of the model in use. If the model changes across the upgrade, and the two models' limits differ, the other model's cached legacy lines that carried the soft words get rewritten once. Taking the current model's limits for those lines instead would give up the protection against changed settings.
- Limits that changed between two lines count as crossed when the context is already past the soft one (review 2697 W1, round-2 N1). A lowered Warn is announced on the next line, and so is a new compaction point under the same Warn, for example after a switch from a 200k window to a 64k one. A raised Warn that the context already passes is announced again once. This still depends only on what precedes the line, so it is prefix-stable.

## Alternatives considered

- **Soft limit:**
  - a stored custom message: permanent and repeating;
  - words on every line above the limit: a constant cost in every later request, and noise.
- **Hard limit:** dev3 calling `compact()` itself at `turn_end`. That duplicates pi's own trigger and its overflow recovery.
- **The model's compact:**
  - compacting from the tool, mid-run: `compact()` aborts the run, cutting the model off between tool calls;
  - returning a compaction draft from a boundary: the summary must be generated by a model call first, which `ctx.compact` already does.
