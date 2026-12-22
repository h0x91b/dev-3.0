# A topic fold leaves pi's system messages in place

Extended on 2026-12-22 by `decisions/2026/12/22/superseded-system-text-leaves-the-request.md`: a system message still keeps its place in the session, but the request leaves out the section versions a later one replaced.

## Context

`context_fold` answered "Queued the fold … It takes effect from your next call", yet the fold never applied: `context_list` still listed the turns and `context_read <from>/topic` said "is not a folded topic". It was first seen right after a stopped `compact`, so the abort was suspected.

## Investigation

A real-lifecycle contract scenario (`abort-compact-fold` in `contract-driver.ts`, fake provider) showed every abort case folds fine: stopped in flight, stopped before the compaction started, after an earlier compaction, a late summary answer. It went red only when dev3's system text changed between turns (task notes live in `appendSystemPrompt`, read fresh per turn). pi 1.7 then appends a `message` entry with role `system` before the next prompt, inside the previous turn's range. `planTopicFold` drafted a `context_edit` on it; pi's `appendContextEdit` accepts only user, assistant, tool-result and custom messages, so building the `turn_end` boundary threw, and `ExtensionRunner.emitBoundary` drops the whole batch on any invalid entry. The error goes to extension error listeners only, and `turn.ts` binds none (`bindExtensions({})`), so nothing anywhere recorded it.

## Decision

`ContextView.inTopic` (`src/bun/harness/context-edit.ts`) mirrors pi's editability rule. `planTopicFold` and the finished-turn listing take only those entries; a system message inside the range is neither carried nor dropped and keeps its place after the carrier. A compaction or branch summary inside a range is still refused.

## Risks

pi's boundary errors are still invisible. Any other draft pi refuses would again vanish behind a "Queued" answer. Binding an `onError` in `turn.ts` that records or reports boundary failures would make that loud; it was left out to keep this fix narrow.

## Alternatives considered

Dropping the system message with the topic: pi refuses it, and it carries the prompt delta the model must keep. Refusing ranges that hold one: most long tasks gain notes, so most folds would be refused. Validating drafts again at `turn_end`: the plan-time rule is enough, and the commit-time failure needs the `onError` binding above anyway.
