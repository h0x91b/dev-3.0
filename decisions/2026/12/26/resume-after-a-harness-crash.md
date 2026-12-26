# A turn goes on by itself when its harness worker dies in a running dev3

Supersedes in part `decisions/2026/12/21/harness-crash-continuation.md` (only a boot could continue) and the worker-death
risk in `decisions/2026/12/22/own-reminders-steer-a-running-turn.md`.

## Context

After a crash of the whole app, half-done work continued at the next start. When only the harness worker died, the same
turn stopped and waited for the user: `recoveryFor` accepted a continuation point only from a boot scan and only for a run
without a `run-end`. The harness is moving to a process of its own, so its death without dev3's becomes the usual crash.

## Decision

- `retry()` passes the session file for every automatic try, and `recoveryFor` takes a run whose worker stopped or fell
  silent as it takes one whose dev3 died. Every other check stays: worktree, session stamp, leaf, author, five minutes.
- The agent gets the same message as after an app crash. A tool call without a result is never repeated by dev3.
- One continuation, never two: a run that goes on and loses its worker again waits for the user, so a chat that kills
  the harness each time cannot loop. This is the limit the app start already had.
- Messages the dead worker never took are in the run's `steersUndelivered`; the run that goes on takes them from the queue.
- The view reads the history again when a run without a prompt follows a running one, and once more at its first word: the
  dead run's text and the note about the interruption are only there. A dead run's call is never shown as running.

## Risks

- A chat in the same worker as the one that hung goes on too, and so does the one that hung, once.
- A worker that dies before it noted a point (a crash while a reply streams right after a delivered steer) still waits.

## Alternatives considered

- Several continuations with a counter: a chat that crashes the harness would take its neighbours down each time.
- A Continue button: the user decided against one.
