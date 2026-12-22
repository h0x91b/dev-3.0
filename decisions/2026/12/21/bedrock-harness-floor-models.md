# Bedrock floor models for the dev3 harness picker

## Context

The dev3 harness lists a Bedrock account's models from pi-ai's built-in `amazon-bedrock` catalog, and the pi.dev overlay stays off (`privacy.ts`). That catalog stops at `global.openai.gpt-6.2-astra`, which an organisation SCP now denies; its replacement `global.openai.gpt-6.3-astra` was missing from the picker.

## Investigation

On 2026-12-21, Bedrock Runtime `converse` (us-west-2) answered `global.openai.gpt-6.3-astra`, `gpt-6-luna`, `gpt-6.2-sol` and `gpt-6.1-terra`, while `gpt-6.2-astra` got AccessDenied from an explicit SCP deny. A pi `completeSimple` turn on a model copied from the 6.2 Astra entry succeeded.

## Decision

`src/bun/harness/bedrock-catalog.ts` holds `BEDROCK_FLOOR_MODELS`, the same pattern as `CHATGPT_FLOOR_MODELS`. Each floor model copies a built-in sibling, and `applyBedrockFloor` registers pi's list plus the missing ones. `harness-worker.ts` applies it to both the model listing and every turn's runtime. A floor entry drops out by itself once pi ships the id.

## Risks

The copied entry inherits the 6.2 Astra price, context window and limits until pi ships the real one. Only the `global.` profile was verified, so `us.` and the bare id are left out.

## Alternatives considered

Upgrading pi: no released catalog has the id yet. A per-account models.json: it has to be set up by hand for every account.
