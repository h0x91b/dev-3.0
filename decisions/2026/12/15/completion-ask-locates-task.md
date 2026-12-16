# A completion dialog lights its task in Active Tasks

## Context

The "Agent requests completion" dialog names its task in the card, but with several agents running the user still has to find that task in the sidebar to judge the ask. A queue of asks makes this harder, and so does a request from another task. Moving the row to the top was considered and rejected (see Alternatives).

## Decision

`ConfirmOptions.onShown` runs when a dialog reaches the screen, not when it joins the queue, and its returned function runs when the dialog leaves. `CompletionOfferDialogHost` uses it to set `showCompletionAskOnScreen({ taskId, projectId })` in `completion-offers.ts` for both merge and agent asks. `ActiveTasksSidebar` gives that row a 3 px `accent-emphasis` ring and an accent fill and lifts it to `z-[91]`, above the dialog's `z-[90]` 50% backdrop, so it is the one undimmed row. Live QA showed a stronger ring alone still read like the selected row (1 px `accent/50` ring) once both were dimmed. No ancestor of the row creates a stacking context today; one that did would cap the lift and the row would dim again. While lifted the row takes no pointer input, so the modal keeps owning it. The lift applies only while the row clears the dialog panel sideways, checked on open and on resize: in a window narrower than about 900 px the centred panel starts under the sidebar, and a lifted row would cover it. There the row stays lit under the backdrop. `useRevealRowWhile` scrolls the row into view (container scroll only, never `scrollIntoView`) and puts the list's scroll back when the dialog leaves. Meanwhile it holds the selected row's reveal (`holdSelectedRowReveal`): that hook ignores the borrowed scroll, defers a reorder that lands during the hold, and replays it once the scroll is restored. The release waits one animation frame: the browser fires the restore's scroll event in the next frame's scroll steps, before rAF callbacks, so that event still lands while the list is held. Without the hold, the ask's scroll read as the user leaving the selected row, and the restore put back an offset from before the reorder, which could leave the selected row off screen. A second `useRevealSelectedRow` instance was rejected for the same reason: two instances share the container's scroll events. The queue draws one dialog at a time, so the highlight follows each ask in turn. A release from a dialog that is no longer on screen does nothing, so the next dialog's mark survives.

A click on Keep session on an agent's ask then opens the task through the host's `onOpenTask`: declining means the user stays with that task. `ConfirmOptions.onCancelClick` tells a pointer click apart from Esc, a backdrop click, an abort and Enter or Space on the button, which all resolve `false`: tapping Esc or Enter through a queue of asks must not hop from task to task. Keep session has autofocus on agent asks, so Enter lands on it; the button's click has `detail` 0 for a keyboard activation, which is the test. On a request from another task, the jump goes to the task being completed, the same one the card names and the sidebar lights; the asking task is named in the title. It does not jump when the dialog closed because the ask settled elsewhere (signal aborted), when the task has no terminal view (`noTaskView`), or after Not now on a merge offer, which postpones the decision rather than turning to the task.

This changes the Dialog-style rule in `decisions/2026/11/09/completion-offer-style-setting.md` that Dialog shows no sidebar marker: the lit row is not a waiting marker, it shows only while the dialog is up.

## Risks

A sidebar scoped to another project or space does not hold the row, and nothing is lit; the dialog's card still names the board. A hidden or hibernated task that the sidebar leaves out gets no light. The jump moves the user off the task they were on, and leaves immersive mode even when that task is the one asking.

## Alternatives considered

- Moving the asking task to the top of Active Tasks: the sidebar's tiers order tasks by what needs the user (`decisions/2026/11/09/coordinators-headerless-sidebar-tier.md` and the tier records), and a reorder under an open modal breaks that. Keeping it on top after Keep session would need a stored pin with its own unpin and expiry.
- Raising the task to P0: it changes a field the user owns.
