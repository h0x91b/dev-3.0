# The soft-limit words name context_fold, under a pinned words version

> Superseded on 2026-12-20 by `decisions/2026/12/20/harness-one-pass-context-cleanup.md`: new lines use words version 3, a one-pass cleanup target; the versioning mechanism below is unchanged.

## Context

The meter's soft-limit words tell the agent how to free space: `free space with context_edit or compact (…)`. The topic fold adds `context_fold`, the tool that frees the most for a finished topic, and an agent that is never told about it at the moment it matters will reach for `compact` instead. But every meter line already sent sits in a cached prefix, so changing the words in place would rewrite each conversation's earlier lines once (`harness-soft-limit-words-every-line`).

## Decision

- `LimitsRecord` (`src/bun/harness/meter.ts`) gains `words`, beside `repeat`. `recordMeterLimits` writes `words: METER_WORDS` (now 2) and appends an entry when the newest one has an older version, even with unchanged limits, exactly as it does for a missing `repeat`.
- `limitsAtLines` carries it into `LineLimits.words`; an entry without it, and every line before the first entry, is version 1. `softLimitWords` picks its text by version: version 1 stays byte for byte, version 2 reads `free space with context_edit or context_fold, or compact (keep goal, constraints, progress, next step)`.
- A conversation running across the upgrade therefore resends every earlier line as it was sent and uses the new words from its next user message on.
- Tests: `harness-context-limits.test.ts` (a line under a version-1 entry stays byte-identical after the upgrade, the next turn's lines name `context_fold`, and the record is appended once); the contract's `WORDS` constant and records carry version 2.

## Risks

- Like `repeat`, an older build ignores `words` and renders version-2 lines with the version-1 text, so the prefix is rewritten once at each switch between versions. That costs cache only.
- Each new tool worth naming in the words needs the next version; the words stay short on purpose (about 45 tokens per line above the limit).

## Alternatives considered

- **Change the words in place:** rewrites every past line once on upgrade, which the cache invariant forbids.
- **Name `context_fold` only in the tool's own description:** the meter line is the one place the agent reads at the moment it is over the limit; a description alone is what the agent ignored before H10b's repeat.
