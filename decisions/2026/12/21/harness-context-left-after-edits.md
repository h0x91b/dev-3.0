# The context meter moves as soon as the agent's context edits are committed, as an estimate

## Context

The composer's "xx% context left" showed the newest reply's measured context. The agent's `context_edit` and `context_fold` calls are committed at their step's end (`turn_end`), but the meter only moved at the next reply's usage, which can be a long model call away: in a held-response fixture it sat on 25% left for 32 s while the context had already dropped from 54k to 23k tokens.

## Investigation

pi 1.7.0 appends the boundary drafts to the session file synchronously and then emits one `entry_appended` session event per entry (`_commitBoundaryDrafts` in `agent-session.js`), before it prepares the next request. No provider reports a post-edit context until the next call, so the only trustworthy figure is the reply's measure less what the committed edits removed, counted the way the tools count (`tokensOf`).

## Decision

`readHarnessUsage` (`src/bun/harness/transcript.ts`, `FreedSinceContext`) returns `contextFreed`: for each target of an edit committed after the measured reply, its size at the measure (its earlier edit, else its original) less its size after the newest edit. Targets newer than the measured reply were never in that measure and free nothing; pi's own omission of a failed attempt always targets such an entry. A reply with tokens resets it to 0, so nothing is taken off twice; a compaction since the reply leaves the context unknown and `contextFreed` 0. The host re-reads usage on `entry_appended` of a `context_edit` (`conversation.ts`, through the existing `LiveUsage`, so reads never overlap). The renderer shows `contextTokens - contextFreed` with a `~`, an "estimated" phrase in the meter's name and a hint row in both usage panels (`liveContext`, `contextSummary` in `ComposerUsageMeter.tsx`).

## Risks

The estimate leaves out what came in after the reply (tool results, the next reply's own text), and the rough count differs from the provider's tokenizer, so it can be a little off either way until the next reply measures again; the `~` says so. In the held-response fixture it read 0.5–0.9% above the next request's real size. It relies on pi emitting `entry_appended` after the append; if a pi upgrade stops emitting it, the meter falls back to moving at the next reply, which is the old behavior.

## Alternatives considered

Summing the `freedTokens` the tool results report: it counts requested edits, so a turn aborted before `turn_end` would deduct edits that never happened. Adding the rough size of everything appended since the reply: a fuller live estimate, but it makes the meter move on every tool result, which the user did not ask for, and it would show an estimate on every turn rather than only after an edit.
