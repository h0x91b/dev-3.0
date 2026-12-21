# Continue only from a verified model boundary

## Context

A dead host can leave a direct request half finished. Replaying it may duplicate a mutation, but asking for manual recovery every time also strands long runs between calls.

## Investigation

In pi 1.7 the session subscriber sees `message_end` before the message reaches disk. The assistant message is stored before tool execution, and `turn_end` sees the whole batch persisted. Live approval can wait before that assistant append.

## Decision

`harness/turn.ts` records the first stream boundary and successful batches, invalidating the previous point before a live confirmation. Only boot can claim a partial reply under `run-turn.ts`'s lock; a minute pulse keeps the five-minute freshness test tied to activity. `continuation.ts` verifies the same directory, file stamp, leaf and matching successful results on the raw branch before the worker appends a dev3 custom message. One continuation spends the existing retry budget and is itself review-only after another crash.

## Risks

Conservative checks can pause on compaction, a failed tool, or a changed file even when no damage occurred. The guard catches repeated calls with matching arguments, not equivalent operations expressed differently; it permits known read tools and literal Git status checks. Unknown in-flight outcomes never reach that guard: the turn stays paused.

## Alternatives considered

An instruction alone cannot decide whether an external write landed. A transaction log for arbitrary subprocesses cannot prove that either, so missing evidence leads to the existing follow-up action instead of a model inference.
