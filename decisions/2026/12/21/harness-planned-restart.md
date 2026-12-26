Updated on 2026-12-26 by `decisions/2026/12/26/update-waits-ten-minutes-for-commands.md`. For an automatic restart no chat pauses while a background command holds it.

Partially superseded on 2026-12-26 by `decisions/2026/12/26/planned-resume-ignores-side-records.md`. Records the model never sees may follow the saved leaf, and a changed SDK goes on from the history instead of asking for review.

Partially superseded on 2026-12-23 by `decisions/2026/12/23/manual-restart-parks-agents.md`. The typing and draft guard no longer thaws paused chats when a person asked for the restart.

# Pause dev3 Agent chats between complete tool batches

## Context

An agent can keep a turn open for hours. A planned restart can wait for one model step and all the tools it issued, then resume from their persisted results.

## Investigation

In pi 1.7.0, subscribers see a message before persistence. The next-turn preparation hook runs after all sibling results, turn-end extensions and the decision to continue. Separate Bun processes with two concurrent sessions proved that pi can continue directly from the tool results.

## Decision

In `harness/turn.ts`, wait at `prepareNextTurnWithContext`. Keep the worker, timers' remaining budget and run lock while `RestartGate.pauseBatch` yields the lease. Only at seal, sync the session and append a synced planned point to the existing ledger. A guard, cancellation or failed update restores leases and releases those same workers.

At boot, `recoverAtBoot` checks planned work first. Under the lock, verify the latest run, chat binding, worktree, SDK and session digest, then consume the point before dispatch. Reuse the run ID and inbox ownership. The worker checks the branch leaf and one matching result per call.

## Risks

Only the pinned SDK has been verified. The adapter in `harness/planned-restart.ts` substitutes next-step preparation for the initial prompt in pi's private session lifecycle. A different SDK or changed state requires review. The additive ledger records leave older readers able to parse the session, but they cannot perform this resume.

## Alternatives considered

Calling `agent.continue()` directly bypasses session retry and before-settle handling. A crash message changes the conversation and a pause at tool completion could split a parallel batch.
