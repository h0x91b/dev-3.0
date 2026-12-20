# Recall a pending steer by taking it out of pi's own queue

## Context
The user asked for an × on their pending Enter steer in the harness "Up next" tray that stops its delivery and returns it for editing. A steer is filed in the task inbox, recorded as a ledger `steer`, then handed to the worker, where pi's `AgentSession.steer` runs input handlers and pushes the message into `agent.steeringQueue`. pi drains that queue synchronously inside `getSteeringMessages` at a step boundary and emits `message_start` before the next model request. Hiding the row alone would still let pi send it.

## Decision
- **Worker** (`turn.ts` `cancelSteer`): decided synchronously against pi's queue, so it can never interleave with pi's drain. A steer still buffered (`early`) or still inside pi's input handlers is marked recalled and dropped at the tagged `agent.steer` wrapper; one in pi's queue is removed by `clearSteeringQueue()` and re-enqueueing the others in order through pi's own untagged `steer`; one no longer in `peekQueuedMessages()` is `taken`. New protocol op `cancel-steer` / reply `steer-cancelled`; `HarnessAccountWorker.cancelSteer` answers `not-running` for a turn it no longer runs.
- **Host** (`HarnessConversations.recallSteer`): `taken` → `delivered`; otherwise the steer is flagged `recalled` (hidden from the tray) and its inbox file removed. Its run-end still lists it in `steersUndelivered`, which is true, so no new ledger record type is needed and older versions read the ledger unchanged. If the turn was released while the worker answered, only a message still waiting in the queue comes back (`takeQueued`); one a later turn took is `delivered`. Recalls are joined per steer and a recalled answer is kept for ten minutes, so a double click or a retry after a lost RPC answer gets the same message once.
- **Renderer** (`HarnessComposer` `recallSteer`): module-level, so the answer lands in the clicked task's draft even after a task switch; the recalled text goes in front of the current draft and the caret stays where the user was typing. Transport failures retry against the idempotent host.

## Risks
`peekQueuedMessages`, `clearSteeringQueue` and the `agent.steer` wrapper are pi 1.7.0 behavior; a pi upgrade that changes how steers are queued must keep the `recall-steer` contract scenario green (it asserts the model never receives the recalled text, and a mutation that skips the queue removal fails it). pi's display-only `_steeringMessages` keeps the recalled text; nothing in dev3 reads it. A dev3 crash between the inbox file removal and the RPC answer loses that one message.

## Alternatives considered
A UI-only hide: rejected, pi would still deliver it. `session.clearQueue()` and re-steer the rest: re-runs input handlers and skill expansion on the survivors. Aborting the turn: the brief forbids stopping the running step. A new ledger record for recalls: unnecessary, as the existing `steersUndelivered` already states the truth.
