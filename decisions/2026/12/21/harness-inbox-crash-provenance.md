# Identify human work in interrupted inbox turns

Superseded in part on 2026-12-26 by `decisions/2026/12/26/user-reviews-steer-a-running-turn.md`: a review is now filed as the user's own message (`user`), not marked `human`.

Superseded in part on 2026-12-26 by `decisions/2026/12/26/every-interrupted-turn-goes-on.md`: a turn no human wrote or steered goes on after a crash too. How a message's author is known stands.

## Context

A human review reaches the harness through the same inbox as handoffs and peer traffic. The original crash continuation in `decisions/2026/12/21/harness-crash-continuation.md` required a checkpoint that only direct sends received.

## Investigation

The review RPC supplies a user origin, but the scheduler dropped it when building the harness sender. In a pi 1.7.0 host killed after a tool result, the inbox run had no checkpoint. Pi also accepts early steers before the first stream delta, so the last user entry may already be a follow-up.

## Decision

Preserve explicit human delivery in the inbox log separately from editable queue ownership. Checkpoint inbox turns because a human can steer a peer turn later. In `harness/recovery.ts`, require matched message hashes, ordered delivered steer IDs, human participation and the existing verified boundary before sending the one custom continuation. Traffic alone leaves the queue free.

## Risks

Inbox turns now use the same temporary private input file as direct turns. Missing provenance, pending steers and older interrupted reviews without checkpoints require manual review. A missing tool result still leaves the outcome for the agent to check.

## Alternatives considered

Guessing from review markup or an absent sender would grant human provenance to automated traffic. Retrying a combined prompt could resend commands, peers and attachments, so inbox and steered turns remain excluded from ordinary retry.
