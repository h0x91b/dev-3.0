# One decisive context cleanup, aiming at 3/7 of the soft limit

Superseded in part on 2026-12-22 by `decisions/2026/12/22/harness-cleanup-until-target.md`: a cleanup is no longer one pass; words version 5 keep it on below the soft limit until a reading at the target.

Superseded in part on 2026-12-21 by `decisions/2026/12/21/harness-context-80-40-95.md`: words version 4 aims at half the soft limit (40 % for the new 80 % default); version 3 lines keep the 3/7 below.

## Context

Past the soft limit the harness agent freed a few percent with small `context_edit` calls every few messages: each pass re-sends part of the prompt, spends a turn, and leaves the context hovering at the limit, so the next line asks again. The words said "free space … or compact" with no amount and no order of preference, and the agent read a tool's `~N tokens freed` as if it were its usage.

## Decision

- `softLimitWords` (`src/bun/harness/meter.ts`) gains words version 3 (`METER_WORDS = 3`): `before more work, one batched context_edit/context_fold of stale bulky output and finished topics toward T% (N); compact only as last resort`. Versions 1 and 2 render byte for byte, so the pinned-words mechanism of `harness-soft-limit-words-name-context-fold` keeps every sent line and the prompt cache intact.
- `cleanupTargetPercent(soft)` = `round(soft% × 3/7)`: 30 % for the default 70 %, the same share of any account, per-model or token-based (GPT Astra) soft limit, so no 70/30 is hard-coded. The token figure is taken from the line's window. It is an aim, not a requirement.
- The standing policy lives in `COMPACT_DESCRIPTION` (`compact-tool.ts`), which every meter line points back to: one large manual cleanup (context_list, batched context_edit, context_fold of finished topics), keep active user instructions word for word plus exact facts, ids, paths, open work and next step; compact only when asked or when selective cleanup cannot keep clear of pi's compaction point; judge by the next meter; if the fixed prompt or needed content keeps it high, carry on until new work refills it. The context-filling-test and waiting-for-the-user carve-outs stay.
- `context_edit`/`context_fold` results now add that the next call's meter shows the usage.

## Risks

- Changing the tool description and the next turn's words rewrites the cached system/tool prefix once per conversation on upgrade; lines already sent are untouched.
- A very low soft limit gives a target the fixed prompt alone may exceed; the policy's "carry on" clause and compact's once-per-turn rule keep that from looping.

## Alternatives considered

- **Fixed 30 % target:** above a custom soft limit below 30 %, i.e. no cleanup at all; and a token-based limit on a 1.05M window would need its own number.
- **soft − 40 points:** goes negative below 41 %.
- **Compact whenever the target is missed:** the coordinator's ruling: compact loses detail a selective cleanup keeps, so it is the last resort only.
