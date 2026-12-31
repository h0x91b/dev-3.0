# Copy the last request, not the session file

## Context

A short brief can lose the decisions needed to continue agreed work. A copy costs tokens on every call and can bias a search or independent review, so a clean start remains the default. The maintainer chose immediate availability rather than a trial.

## Investigation

Pi 1.7.0's `forkFrom` and `createBranchedSession` copy entries, not the request after dev3's context handlers. GPT folds tool removals into its initial declarations; Claude moves its last cache breakpoint and effort marker to the end. Both changes can invalidate the prefix.

## Decision

`subagent-fork.ts` takes only the projected messages before the unanswered call, not options, raw folded text or the parent's spend. It seeds an independent session, keeps the account, model, effort and provider cache key, and disables continuation over the parent's thread or socket. The first send checks the serialized prefix against the parent's digest and refuses a mismatch. Only a worker without a model override can opt in.

The copied instructions, grants and open work are background. A new system handoff scopes the task; parent-only tools have no executors and their names are blocked even for extensions. The CLI refuses board actions, including after a restart. A copy's cleanup, compaction and subsequent runs use its own entries.

## Risks

Matching bytes cannot guarantee a hit after eviction or a provider change. As with any worker, the shell is not a sandbox: the handoff scopes what the model may do, not what arbitrary programs can do. A copied session stores another copy of the visible history, including images.

## Alternatives considered

Replaying the raw session could resurrect removed material, charge old usage or resume someone else's task. Building a new prompt with fewer tools would miss the cache; giving the child the parent's executors would grant authority it must not have.
