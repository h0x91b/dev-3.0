# The dev3 meter repeats the soft-limit words on every line at or above the limit

> Superseded in part on 2026-12-20 by `decisions/2026/12/20/harness-soft-limit-words-name-context-fold.md`: new lines name `context_fold` too, under a `words` version pinned like `repeat`; the words quoted below are version 1, kept byte for byte on lines already sent.

## Context

H10b put the soft-limit words only on the meter line that crosses the limit (`harness-context-limits`). In a real GPT Astra run (272k window, defaults 70/85) the agent got the words once at 73 %, then saw five calls at 73–80 % with bare numbers, two of them the first calls of new user messages, and did nothing. The user ruled that from the soft limit on, every call carries the advice, and that the advice says what to do, not only that the context is over the limit.

## Decision

- `withMeters` (`src/bun/harness/meter.ts`) adds the words to every line whose known fill is at or above that line's soft limit. A "context unknown" line (after a compaction, until a newer reply) carries none, and a line below the limit carries none, so a `context_edit` or a compaction that brings the fill back under stops them.
- The new words say what to do: `over the 70% soft limit, pi compacts at 85%: before a step that could reach 85%, free space with context_edit or compact (keep goal, constraints, progress, next step)`. Without a dev3 compaction point they say "before a large step". The `compact` tool's description and its `instructions` parameter ask for the same four things, and carry the exception for a user who has said they are testing how the context fills (an explicit statement, so the agent cannot infer it); that exception is too long to repeat on every line.
- **The rule is pinned like the limits.** `recordMeterLimits` now writes `repeat: true` into each `dev3-context-limits` entry and appends one when the newest entry lacks it, even with unchanged limits. `limitsAtLines` returns `LineLimits`, whose `repeat` is required, and `withMeters`, `formatMeter` and `softLimitWords` take only that, so no caller gets a rule by default; lines before the first entry and lines under an entry without `repeat` were written by an older build, so they keep the crossing-only rule and the old words. A conversation running across the upgrade therefore resends every line already sent byte for byte, and repeats the words from its next user message on.
- Review 2697's announcement of changed limits needs no code of its own on repeating lines: a line past the soft limit always says it, with the limits pinned for it. A raised soft limit above the fill stops the words.
- Tests: `harness-context-limits.test.ts` (repeated calls in one turn, the first call after a new message, a drop below the limit, a raised and a lowered limit, a model switch, and an older build's lines kept as sent); the `context-limits` contract scenario (a 10 % session where every call is over the limit, prefix stability, and the records carrying `repeat`).

## Risks

- About 40 tokens per call above the soft limit stay in every later request. They are cached, and the advice is what the user asked for; the agent can still drop old replies with `context_edit`.
- Changing the `compact` tool's description changes the tool list, so every session's cached prefix breaks once on upgrade, as any tool-text change does.
- A downgrade, or an older build that continues a session the new build wrote, ignores `repeat` and renders those lines crossing-only, so the prefix is rewritten once at each switch between versions. That costs cache only, but `~/.dev3.0` is shared by every installed version.
- Old-build lines are recognised only through the missing `repeat` flag. An entry hand-written with `repeat: true` around older lines would rewrite them once.

## Alternatives considered

- **Repeat on every line with no pinning:** simpler, but every conversation past the limit at upgrade time would rewrite its earlier lines once, which the cache invariant forbids.
- **Repeat every Nth call, or only on the first call of each user message:** the user asked for every call; a gap is exactly what the agent ignored.
- **Keep the old words while repeating:** they say "free space or compact" but not when, or what to keep; the user asked for a directive.
