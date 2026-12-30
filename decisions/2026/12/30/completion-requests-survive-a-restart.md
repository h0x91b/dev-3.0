# Unanswered completion requests survive a restart

## Context

A completion request lived only in the app's memory, so any restart, usually an automatic update, dropped every unanswered one and the user could no longer answer. After the CLI's ten-minute wait no agent waits either, and a later approval still completes the task by design; only a restart broke that.

## Investigation

The app log showed three requests pending for over an hour, an automatic update, and a new process that never heard of them. An answered request must not return, so the stored form has to be removed synchronously, before anyone hears the answer.

## Decision

One file per `complete` request (`src/bun/completion-request-store.ts`), removed by `resolveAgentRequest`; `restoreCompletionRequests` (`src/bun/completion-request-restore.ts`) reloads them before the CLI socket opens and keeps only those whose task still runs the same run. Loaded requests are not listed until that check passed, and `listPendingCompletionRequests` and `announceLostApprovals` wait for it. Cancel, reset and launch requests are unchanged.

## Risks

Work typed into a surviving terminal while dev3 is down is not seen, and an older build ignores the files. A request owned by one of two running dev3 processes is adopted only at a start after its owner died. A crash between the answer and the finished move loses the approval, as before.

## Alternatives considered

Delaying the update: it does not cover a crash or a manual quit. Asking agents to ask again: their turns have ended and nothing wakes them. A field in `tasks.json`: its write is asynchronous, so an answered request could return.
