# GPT Astra's dev3 context limits are set in tokens, not percents

Superseded in part on 2026-12-22 by `decisions/2026/12/22/chatgpt-astra-token-window.md`: GPT-6.3 Astra on a ChatGPT sign-in runs a 600k window with cleanup at 350k and compaction at 400k, never this family; every other Astra listing is unchanged.

Superseded in part on 2026-12-21 by `decisions/2026/12/21/harness-context-80-40-95.md`: the defaults are now 80 / 95, so a 272k listing warns at 217.6k and pi compacts at 255,616 (its 16,384-token reserve floor); the family's 220k / 300k are unchanged.

## Context

The user asked for built-in limits for GPT Astra models: every model id containing "astra", from any provider. Providers that list Astra with a 1.05M window (OpenRouter, Vercel, Azure, Bedrock, opencode, Copilot) would compact at about 892k on the 70 / 85 defaults. All of that sits past the 272k price step, where input and cache cost double. openai, openai-codex and radius list the same model at 272k. A percent cannot be right for both windows: the cost boundary is a token count.

## Decision

- **The family table.** `MODEL_FAMILY_LIMITS` in `src/shared/harness-context-limits.ts` holds one family: GPT Astra, soft at 220,000 tokens and hard at 300,000. `modelFamily(key, window)` matches on the id after the provider, so a provider named "astra" does not count.
- **Only on windows where 300k is reachable** (the user's ruling on review 2697 N2, refined in round 3). `modelFamily` returns the family only when the window is at least `familyMinWindow` = 300k + pi's 16,384 reserve floor = 316,384 tokens. Under that, pi could not compact at 300k: 300k clamps to 95 % and the floor moves it lower, so the note's "compacts at 300k" would be false. The 1.05M listings use the family, and the 272k ones run on the account's values, else 70 / 85 (about 190k / 231k).
- **Conversion.** `limitsForModel(setting, key, { contextWindow })` converts the tokens to fractions of that model's window and clamps them like any other value. Family and override values resolve without whole-percent rounding, so 300k stays 300k, also after Settings stores it in an override (review 2697 round-3 W1). Only the account's values are rounded to whole percents; Settings writes whole percents anyway, so the rounding only tidies a hand-edited file.
  - On a 1.05M window that is about 21 % / 29 %.
- **Precedence**, field by field:
  1. the user's model override;
  2. the family default;
  3. the account's values;
  4. 70 / 85.

  The family beats the account's values on purpose, where it applies. Account values are percents chosen with ~200k windows in mind, and any account percent above 26 % on a 1.05M window lands past the price step. Someone who wants Astra elsewhere sets a per-model override, which always wins.
- **Wiring.** The window threads through `turn.ts`. The meter and pi's per-model `reserveTokens` share one resolver (`hardLimitOverrides(models, limitsFor)`), so the warning and the compaction cannot disagree.
- **Prompt cache.** The family limits go through the session pinning (`dev3-context-limits` entries). A running Astra conversation keeps its earlier meter lines, and only later turns change. The "before" limits are resolved with `families: false`, because lines written before this change never used them. A conversation that moves between a 272k and a 1.05M window records each window's limits as it switches. Meter lines render against the window in use, so each model is resent exactly the lines it saw; its prompt cache is its own anyway.
- **Settings.** `HarnessContextLimitsPanel` gives each listed Astra model on a window of 316k or more a row of its own without an override. A 272k listing gets no such row: it runs on the account's values and can get an override like any other model.
  - The row says "dev3 default for GPT Astra on windows of 316k tokens or more: warns at 220k and compacts at 300k…" and shows its token line.
  - It has no Remove button. Editing a value stores an override. The other value keeps its exact figure, so 300k stays 300k; it moves, with a note, only when the 5-point gap forces it (`applyLimit`).
  - These models are not offered under "Add model override". They are also left out of the account-level "smaller windows" line, since they do not run on the account's values.
- **Tests.**
  - `harness-context-limits.test.ts` covers matching, the 316,384 boundary, an edited override resolving to exactly 300k, both windows, the reserve on each, the precedence, `families: false` and the meter words across a 272k ↔ 1.05M switch.
  - The `context-limits` contract scenario pins the recorded limits for 1.05M and 272k models, for the account values, for an override, and for one conversation switching windows twice.
  - `HarnessAccountsBlock.test.tsx` covers the rows.

## Risks

- **The window must be known.** A model pi does not list, or lists without a window, falls back to the account's values. The meter still knows the window from the model itself.
- **Name matching is loose.** Any id with "astra" in it matches, including a future unrelated model. That is the user's rule, and an override fixes a wrong match.
- **An override is per model key.** When a row is edited, the family default is converted on that model's window. The same model id under another provider keeps the family default.

## Alternatives considered

- **The family on every window, 272k included.** It was the first version: 220k soft (81 %) and 300k clamped to 95 %, so pi compacted at about 256k by its reserve floor. The user ruled it out: on 272k the account's values are the expected behaviour.

- **Account values beat the family.** This would be simpler to explain. But account percents silently cross the price step on 1.05M windows, which defeats the point.
- **Token units for every limit.** Most models have one window everywhere, and percents read better there. Only a family that is listed with several windows needs tokens.
- **Rounding converted values to whole percents.** This turns 300k into 304.5k on 1.05M, past the number the user chose.
- **Gating at exactly 300k** (round 2). Between 300,001 and 316,383 tokens pi compacts at 283.6k–299.6k while the note promises 300k. No provider lists such a window today, but the gate costs nothing.
