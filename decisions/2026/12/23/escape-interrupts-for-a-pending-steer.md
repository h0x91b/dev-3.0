# Escape with a steer pending interrupts the step, inside the same run

## Context
A steer waited for the current step: a long command or reply could hold it for minutes. Escape was no help, since it stopped the turn and the steer went back to the held queue, waiting for another key press. The user wants Escape to mean "read this now" whenever their own message is already under Steering.

## Decision
- **Same run.** `interrupt-steer` reaches the turn in the worker (`interruptForSteer` in `src/bun/harness/turn.ts`), which aborts pi's active loop with `agent.abort()`, never `session.abort()`. pi sees messages still queued after the loop ends and continues with a fresh signal. The run id, the ledger and `stoppedBy` do not change, so nothing about it looks like a Stop, and a dead worker returns the steer to the queue as before.
- **`finishTurn` ends an interrupted step.** Left alone, pi takes the steers right after an aborted tool batch and then cuts the request that should answer them. Returning `end` while an interrupt is open makes pi leave the loop first.
- **Abort only while a step runs.** `stepping` spans `prepareRequest` to `finishTurn`. Between two steps pi is about to take the steers itself; if it did not, the next `prepareRequest` aborts before the request leaves.
- **Bound to steers, not to a moment.** The key sends the run id and the steer ids the view saw. The worker acts only if pi still holds one of them, and that check is atomic with pi's own drain. A late, repeated or foreign Escape does nothing, and never falls back to Stop. The view also ignores Escape for one second after a steer lands.
- **A steer on its way counts as pending.** Escape after Enter or the tray's "Steer now" waits for dev3's answer, which names the ids the turn took, then interrupts for those once. A refusal, or a message that started the next turn, leaves nothing to interrupt, and that Escape never becomes a Stop. The Stop button does not wait.
- **Only the user's own steers cut in.** Other agents' messages, reminders and notices leave pi's queue for the hand-over and take the next ordinary step. Tab rows stay queued.
- **Never a decision.** While an approval or a blocking `ask_user` waits, Escape does nothing and the row says what the steer waits for. A batch that would ask during the hand-over is not run and not parked, and the model reads that this is neither approval nor refusal.
- **No two writers.** pi waits for every aborted call to end. A tool that ignores its signal delays the hand-over by the rest of its own run. A compaction is not cut: the steer goes right after it. Stop still works meanwhile.
- **Subagents** belong to the host (`async-subagents.md`), so they keep working.

## Risks
An aborted command may have done half its work, exactly as after Stop; the model reads `Command aborted` and what was printed. The rules lean on pi internals (`finishTurn`, `peekQueuedMessages`, the continue after a loop that ends with messages queued); the `steer-interrupt` contract scenario fails if a pi upgrade changes them.

## Alternatives considered
The host stops the run and starts a new one with the steer: rejected. It needs a second kind of stop in the ledger, reloads the session, and opens a gap in which the queue, an update or a crash can come between. Interrupting on every Enter: rejected, a steer often adds to the work instead of replacing it. Escape stopping the turn when the interrupt cannot act: rejected, one key press would then throw work away depending on timing.
