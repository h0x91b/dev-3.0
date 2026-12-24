# dev3 Agent context defaults: warn at 80 %, clean up toward 40 %, compact at 95 % within pi's reserve

Superseded in part on 2026-12-24 by `decisions/2026/12/24/claude-context-limits-in-tokens.md`: Claude on a 1M window cleans up from 550k to 100k and compacts at 600k; the percents still hold for smaller Claude windows.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/chatgpt-astra-token-window.md`: GPT-6.3 Astra on a ChatGPT sign-in has fixed token limits instead of 80 / 40 / 95.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/harness-cleanup-until-target.md`: a cleanup is no longer one pass; words version 5 keep it on below the soft limit until a reading at the target.

## Context

The user moved the native dev3 Agent's context policy: the soft-limit warning from 70 % to 80 % of the window, one selective cleanup aimed at 40 % (an aim, not a requirement) instead of 30 %, and pi's auto-compaction from 85 % to as close to 95 % as is safe ("the higher the better, maybe 92 %"). The coordinator added that pi's and the provider's safety reserves must not be weakened to reach 95 %, and asked for per-window caps over a blanket reduction.

## Investigation

- pi compacts when `contextTokens > contextWindow - reserveTokens`, checked before a prompt and after each tool batch (bundled `docs/compaction.md`). `reserveTokens` only decides when; a summary request sizes its own output.
- pi-ai clamps every request's `max_tokens` to `window - estimate - max(4,096, 15 % of the estimate)`, falling back to a 4,096 margin capped at 32,768 when that leaves too little (`clampMaxTokensToContext`). So the answer room at pi's point is about `reserveTokens - 4,096`.
- On 272k, 5 % is 13,600 tokens, under pi's own default reserve of 16,384 (dev3's `MIN_RESERVE_TOKENS` floor): 258,400 would leave about 9.5k for an answer, 255,616 leaves 12.8k.
- Measured through the real worker against a strict fake provider that refuses `input + max_tokens > window` (`context-boundary` in `harness-contract.test.ts`): no compaction 600 tokens under each point, compaction 400 past it, for 64k (48,000), 128k (111,616), 272k (255,616), 1.05M (997,500) and a 90 % override (945,000). Every summary request fit the window. A tool batch jumping to 266k, and one jumping past the whole window (289k), compacted mid-run before any oversized request. An answer cut by `length` and a provider counting 20k above pi's estimate each recovered with one compaction and a retry.
- The same strict provider with pi's own `keepRecentTokens` (20k), histories of 6 to 13 turns and a strict 272k GPT-6 Luna beside the model (`context-boundary-turns`): the point stayed exact to the token, the jumps and the overcount recovered the same way, and pi kept about the last 21k turn.

## Decision

- `DEFAULT_CONTEXT_LIMITS` (`src/shared/harness-context-limits.ts`) is `{ soft: 0.8, hard: 0.95 }`. The reserve floor stays: `reserveTokensFor` never goes under 16,384 (or a quarter of a small window), so the 95 % acts as the highest safe point per window. It is 95 % from 327,680 tokens up, 94.0 % on 272k, 91.8 % on 200k, 87.2 % on 128k, 75 % on 64k. `limitsOnWindow` keeps the warning 5 points under that point, so it stays at 80 % on windows from about 109k.
- The meter and Settings already show the effective point (`pi compacts at 94%`; Settings lists the smaller windows with their percent), so no second number is invented. `effectiveHard` now reports an earlier point only where the floor raised the reserve: whole-token rounding on a window like 1,047,576 had listed gpt-4.1 as "compacting earlier" at 95 %.
- Cleanup target: meter words version 4 (`METER_WORDS`) aims at half the soft limit (`cleanupTargetPercent`): 40 % for 80 %, 35 % for a custom 70 %, about 105k-116k for GPT Astra's 220k. Version 3 lines keep 3/7 byte for byte, so lines already sent, and the prompt cache, do not change.
- Unchanged: the compact guard's separate 16,384-token next-step allowance (on 272k it declines a model's compact up to 239,232 tokens), `/compact`, overflow recovery, explicit account, model and pi `reserveTokens` settings, and GPT Astra's 220k / 300k token limits on windows of 316,384 tokens or more.
- Existing chats take the new limits from their next turn: the turn pins them in a `dev3-context-limits` entry, so earlier meter lines are not rewritten. Settings that store explicit soft or hard values keep them.

## Risks

- The answer room at pi's point drops on 272k from 32,768 (at 85 %) to about 12.8k. A longer answer there ends in `length` and costs one compaction and a retry. The contract test covers that recovery.
- A provider counting well above pi's estimate fails one request before recovery. That can happen at any threshold; less headroom makes it likelier.
- GPT-6 Luna (`luna-compaction.ts`) takes a summary only when `fitsLuna` leaves 15 % estimate margin and 16,384 output tokens: at most about 222k of input on a 272k Luna. Compacting a 272k model at 255.6k sends about 231k to 254k to summarize, so Luna is skipped and the selected model writes the summary, as before Luna existed: safe, and slower. Luna still takes 128k models, overflow recovery and any 272k override up to about 90 % (it did at 85 %). The real Luna window comes from the ChatGPT catalog and was not checked live.
- An older build that reads a session with a version 4 entry renders those lines with its version 2 words: a cache miss in that build only, nothing lost.

## Alternatives considered

- **95 % exactly, reserve 13,600 on 272k:** rejected. It cuts under pi's own default reserve, which the coordinator ruled out.
- **A blanket 92 %:** loses up to 3 points on every window of 328k or more, where 95 % is safe, and still sits under the floor's point on smaller windows.
- **A fixed 40 % target:** meaningless under a custom soft limit near 40 % or below. Half of any soft limit keeps the target under it.
