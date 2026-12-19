# GPT Astra's dev3 context limits are set in tokens, not percents

## Context

The user asked for built-in limits for GPT Astra models: every model id containing "astra", from any provider. Providers that list Astra with a 1.05M window (OpenRouter, Vercel, Azure, Bedrock, opencode, Copilot) would compact at about 892k on the 70 / 85 defaults. All of that sits past the 272k price step, where input and cache cost double. openai and openai-codex list the same model at 272k. A percent cannot be right for both windows: the cost boundary is a token count.

## Decision

- **The family table.** `MODEL_FAMILY_LIMITS` in `src/shared/harness-context-limits.ts` holds one family: GPT Astra, soft at 220,000 tokens and hard at 300,000. `modelFamily` matches on the id after the provider, so a provider named "astra" does not count.
- **Conversion.** `limitsForModel(setting, key, { contextWindow })` converts the tokens to fractions of that model's window and clamps them like any other value. Fractions converted from tokens skip whole-percent rounding (`contextLimits(…, exact)`), so 300k stays 300k.
  - On a 1.05M window that is about 21 % / 29 %.
  - On 272k, soft is 81 % and hard clamps to 95 %. pi's reserve floor then compacts at 272k − 16,384 ≈ 256k.
- **Precedence**, field by field:
  1. the user's model override;
  2. the family default;
  3. the account's values;
  4. 70 / 85.

  The family beats the account's values on purpose. Account values are percents chosen with ~200k windows in mind, and any account percent above 26 % on a 1.05M window lands past the price step. Someone who wants Astra elsewhere sets a per-model override, which always wins.
- **Wiring.** The window threads through `turn.ts`. The meter and pi's per-model `reserveTokens` share one resolver (`hardLimitOverrides(models, limitsFor)`), so the warning and the compaction cannot disagree.
- **Prompt cache.** The family limits go through the session pinning (`dev3-context-limits` entries). A running Astra conversation keeps its earlier meter lines, and only later turns change. The "before" limits are resolved with `families: false`, because lines written before this change never used them.
- **Settings.** `HarnessContextLimitsPanel` gives each listed Astra model a row of its own without an override.
  - The row says "dev3 default for GPT Astra: warns at 220k and compacts at 300k tokens…" and shows its token line, including the real compaction point on 272k.
  - It has no Remove button. Editing a value stores an override. The other value keeps its exact figure, so 300k stays 300k; it moves, with a note, only when the 5-point gap forces it (`applyLimit`).
  - These models are not offered under "Add model override". They are also left out of the account-level "smaller windows" line, since they do not run on the account's values.
- **Tests.**
  - `harness-context-limits.test.ts` covers matching, both windows, the reserve on 1.05M, the precedence and `families: false`.
  - The `context-limits` contract scenario pins the recorded limits for 1.05M and 272k models, for the account values and for an override.
  - `HarnessAccountsBlock.test.tsx` covers the rows.

## Risks

- **The window must be known.** A model pi does not list, or lists without a window, falls back to the account's values. The meter still knows the window from the model itself.
- **Name matching is loose.** Any id with "astra" in it matches, including a future unrelated model. That is the user's rule, and an override fixes a wrong match.
- **An override is per model key.** When a row is edited, the family default is converted on that model's window. The same model id under another provider keeps the family default.

## Alternatives considered

- **Account values beat the family.** This would be simpler to explain. But account percents silently cross the price step on 1.05M windows, which defeats the point.
- **Token units for every limit.** Most models have one window everywhere, and percents read better there. Only a family that is listed with several windows needs tokens.
- **Rounding converted values to whole percents.** This turns 300k into 304.5k on 1.05M, past the number the user chose.
