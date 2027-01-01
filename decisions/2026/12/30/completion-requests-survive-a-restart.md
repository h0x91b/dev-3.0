# Unanswered completion requests survive a restart

## Context

A completion request lived only in the app's memory, so any restart, usually an automatic update, dropped every unanswered one and the user could no longer answer. After the CLI's ten-minute wait no agent waits either, and a later approval still completes the task by design; only a restart broke that.

## Investigation

The app log showed three requests pending for over an hour, an automatic update, and a new process that never heard of them. An answered request must not return, so the stored form has to be removed synchronously, before anyone hears the answer.

## Decision

One file per `complete` request (`src/bun/completion-request-store.ts`), removed by `resolveAgentRequest` (cancel, reset and launch requests are unchanged); `restoreCompletionRequests` (`src/bun/completion-request-restore.ts`) reloads them right after the CLI socket opens, in the same synchronous step, and keeps only those whose task still runs the same run; a completion ask, `listPendingCompletionRequests` and `resumeAwaitedApprovals` wait for that check. A request whose board cannot be read stays unseen by lists and asks, though new work still withdraws it; one whose file vanished during the check counts as withdrawn. New work or the end of the run removes every file of the task, whichever process owns it, while an answer or a stale request removes only its own and older ones. An approval whose file is gone by then completes nothing and is reported on the task, and a file that can be neither deleted nor emptied is tried again every 30 seconds. A request is also bound to the task description it was asked about: a changed one ends it as new work does, and the approved move is guarded against it up to the write that opens the teardown, which comes before any cleanup, so a refusal costs the live task nothing.

## Risks

Work typed into a surviving terminal while dev3 is down is not seen, and an older build ignores the files. Of two running dev3 processes only the owner shows a request; another takes it over at its own start, once the owner or its socket is gone. A restart while storage is still failing can bring an ended request back (accepted by the user), and a request whose file could not be saved is not checked. A crash between the answer and the finished move loses the approval, as before, and one while a parked request is rewritten in place can lose that request. A description edit that lands after teardown has begun no longer stops it.

## Alternatives considered

Delaying the update: it does not cover a crash or a manual quit. Asking agents to ask again: their turns have ended and nothing wakes them. A field in `tasks.json`: its write is asynchronous, so an answered request could return.
