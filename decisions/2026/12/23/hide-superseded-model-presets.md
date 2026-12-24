# Presets on superseded models are hidden from new choices, never deleted

## Context

Claude Code and Codex listed five Opus and four Sol generations. The user asked to keep the latest two of each line, for these two agents only.

## Investigation

Deleting a preset from `DEFAULT_AGENTS` does the wrong thing twice. `mergeWithDefaults` treats a stored id it no longer knows as the user's own, so existing installs keep the row. And `findConfig` sends an id it cannot find to the agent's default: a task on `codex-5.6-luna-medium` (Standard) would resume on GPT-6.3 Astra Bypass, with another model, price and permission level.

## Decision

The definitions stay. `SUPERSEDED_MODELS` in `src/shared/superseded-models.ts` names the models, and `offeredConfigurations` leaves their shipped presets out of every list a user or agent picks from: `buildPickerGroups` (launch dialogs, columns, Settings), the automation and AI Review selects, and `dev3 agent list`. `findConfig`, resume, favorites and statistics read the full list as before.

A hidden preset is still listed when it is the current selection or the agent's default. A user's own preset, or a shipped one they edited in any way, is never hidden (`isUneditedPreset`). The Settings preset library reaches hidden presets through its search field.

Two exceptions to the filter:

- **Third-party backends.** Opus 5.6 and Sonnet 5.6 have no Bedrock profile in the EU or Japan (`BEDROCK_GEO_GAPS`), so an agent on Bedrock keeps the full list.
- **The pxpipe proxy.** All its presets run on Fable 5. They appear once the user turns the proxy on, because that switch exists only to unlock them.

GPT-5.6 Terra is the second newest Terra but is hidden too: OpenAI retired it in Codex in favour of GPT-6.1 Terra, which dev3 now ships. The Codex Plan presets moved from GPT-6 Sol to GPT-6.2 Sol, without a version bump: a bump resets the name, model and arguments of an edited preset too. Only a row that still equals the old shipped one moves (`RETIRED_SHIPPED_PRESETS` in `src/bun/agents.ts`). The factory AI Review moved from Opus 5 to Opus 5.6.

On Bedrock, an AI Review nobody configured stays on Opus 5, the previous default: AWS may refuse Opus 5.6 to an account without its data-retention terms, and dev3 cannot see that. Japan never had an Opus 5 profile, so it runs Opus 4.8 (`defaultReviewConfigId` in `src/shared/review-default.ts`). A model the user mapped to their own Bedrock id counts as served, and a saved pick is never replaced. The old stamped default `claude-bypass-sonnet` is now read as an empty id, "never chosen", instead of being rewritten to a fixed preset. Project Settings shows the same default, because saving any setting there stores it.

## Risks

- A new model does not push the oldest one out by itself: whoever adds it edits `SUPERSEDED_MODELS`. `superseded-models.test.ts` pins the offered list, so the change cannot go unnoticed.
- A project that saved AI Review on Opus 5 keeps it. A saved pick and a saved default look the same.

## Alternatives considered

- Delete with a remap: needs an exact successor per mode and effort, follows one hop only, and still changes the model of old tasks.
- A `hidden` flag on each preset: the merge writes default fields into the user's `agents.json`, so it would outlive a later change of mind.
- Rely on the account catalog probe: it covers Codex only, and reports what an account can run, not what is worth offering.
