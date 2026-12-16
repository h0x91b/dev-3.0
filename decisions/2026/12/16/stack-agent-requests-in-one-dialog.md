# Stack waiting agent requests in one dialog

## Context
Agent confirms (completion, cancel and reset asks) queued in `ConfirmHost` and each took its own unsolicited turn. Answering one was a click, so the next waited out a fresh 15 s quiet window and popped up as a new modal: five completion asks were five modals, 15 s apart, and the user could not see how many were left.

## Decision
- `ConfirmHost` (`src/mainview/confirm.tsx`) shows every waiting agent confirm in **one dialog** with a pager in the badge row: `2 of 5`, previous/next buttons, and ←/→ (`agent-request-previous`/`-next` in `keymap.ts`, conflict group `agent-request`, ignored in text fields and while the keyboard guard is unarmed).
- The stack holds **one turn** (`confirm:stack:<round>`) for as long as it has requests, so answering one brings up the next in place: no remount of the frame, no new quiet window. The idle gate still decides when the stack first appears. A dialog the user asked for still goes ahead of a stack that has not got its turn yet, and waits behind one already on screen.
- The frame (`ConfirmDialog`) outlives the requests; the per-request part (`ConfirmBody`) is keyed by request, so its deferred unsaved-work check and its autofocused decline start fresh.
- A body that replaced an answered request ignores clicks for `STACK_ADVANCE_CLICK_GUARD_MS` (400 ms): the second click of a double-click must not answer a request the user has not read.
- Opening a request's task from its subject card (`moveOffersToTask` in `CompletionOfferDialogHost`) bumps the round: the turn is handed back and the rest of the stack waits for the user to go quiet again, instead of sitting over the task they just opened.
- Launch and secret requests (`AgentLaunchRequestModal`, `SecretRequestModal`) are not in the stack: they have their own queue in `App.tsx`, a countdown and input. They still share the one unsolicited turn, so they wait for the stack to end.

## Risks
A user can now answer several destructive requests in a row without a 15 s pause between them. Each still shows its own task card, reason and gated unsaved-work check, the decline keeps focus, and a fresh Enter press or a click is needed per request; a held key is a repeat and the guard drops it.

## Alternatives considered
A list with per-row actions: loses the per-request card, reason and gated check, and puts several red buttons side by side. A bulk "Complete all": destroys N worktrees in one click across N separate unsaved-work checks, and mixed kinds (complete/cancel/reset) make "all" ambiguous. Folding launch/secret requests into the same pager: different modal, countdown and input; left for later.
