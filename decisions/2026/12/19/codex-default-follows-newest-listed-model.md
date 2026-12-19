# The Codex default moves to GPT-6.3 Astra; older presets are flagged, not pruned

## Context

On 2026-12-19 a default Codex launch (`codex-default`, then `gpt-6-astra`) failed at once under codex-cli 0.177.1:
"The 'gpt-6-astra' model is not supported when using Codex with a ChatGPT account." The GPT-6.3 Astra presets already
shipped (#2560) but sat at the end of existing installs' lists, because `mergeWithDefaults` appends new presets.

## Investigation

The account catalogs (`models_cache.json`, fetched the same day) disagree per account: one ChatGPT account listed only
`gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.1-terra` and `gpt-6-luna`; another listed every GPT-6.x model including
`gpt-6-astra`. `gpt-6.3-astra` was the backend's `priority: 1` model and the only Astra on both lists.

## Decision

`codex-default` (`src/shared/types/coding-agents.ts`) now pins `gpt-6.3-astra` at Medium, version 13, so stored
copies refresh through `mergeConfig`. The duplicate `codex-6.3-astra-medium-bypass` is retired
(`DEPRECATED_CONFIG_IDS` in `src/bun/agents.ts`, remapped to `codex-default`), and `codex-6-astra-medium-bypass`
returns as a plain GPT-6 Astra row. `AGENTS_LAYOUT_REVISION` 17 moves the 6.3 rows to the top once.

No preset is pruned: a rejection is per account, so deleting `gpt-6-astra` would take it from accounts that still
have it. The account-catalog filter (`decisions/2026/09/29/filter-model-picker-to-account-catalog.md`) already marks
those rows unavailable per account. Pruning stays for a model no account can run, as with `gpt-5.3-codex`.

## Risks

- `gpt-6.3-astra` needs codex-cli 0.177.0 (`agent-model-cli-requirements.ts`); an older CLI gets the existing upgrade
  notice on the default launch.
- An account whose catalog lacks `gpt-6.3-astra` still fails on the default; nothing yet swaps an unavailable default.

## Alternatives considered

- **A new id as `defaultConfigId`, leaving `codex-default` on GPT-6 Astra.** Rejected: every install that saved
  `codex-default` as its pick would keep launching the rejected model.
- **Prune GPT-6 Astra.** Rejected for the per-account reason above.
