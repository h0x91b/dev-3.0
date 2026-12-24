# Hold unsolicited dialogs while a full-screen viewer is open

Superseded in part on 2026-12-24 by `decisions/2026/12/24/hold-background-toasts-under-popups.md`: background toasts now wait while a viewer or any other popup is open. The viewer's own feedback still shows at once, and the dialog rules here are unchanged.

## Context
The user watching an image, a video or an artifact got agent completion/cancel asks, "Branch merged" offers and launch requests popped over it. Worse, the launch and secret modals sit at `z-[60]`, under the viewers' `z-[70]`: a launch request granted the turn while the user was quietly looking at media drew *behind* the viewer, the host re-armed its countdown on display, and it auto-approved after a minute where nobody could see it.

## Investigation
Inventory of unsolicited dialogs: the ConfirmHost agent stack (completion, cancel, reset asks), `AgentBatchRequestModal`, the App launch/secret queue and `MergeCompletionBatchModal` all take `useUnsolicitedDialogTurn`. The lone "Branch merged" offer did not: it went through `confirm()` without `agentInitiated`, so ConfirmHost treated it as a dialog the user asked for and showed it at once over anything. Auto-hibernate suggestions and the interface-onboarding invitation already gate themselves on open overlays (`role=dialog`, overlay layers), so they stay as they are.

## Decision
- **One hold in the existing turn** (`src/mainview/unsolicited-dialog-turn.ts`): `useHoldUnsolicitedDialogs(active)` counts open full-screen viewers. While any holds, no unsolicited dialog gets a new turn (no polling; the last release calls the waiting dialogs back, and they still pass the ordinary quiet window). A dialog already on screen keeps its turn. `TaskImageViewer` always holds; `TaskArtifactViewer` holds while `modal` (popup or fullscreen).
- **The docked artifact panel does not hold.** It is a side panel beside a live terminal that stays open for hours; holding there would hide every agent request for the whole working session.
- **Auto-approval stays held.** `agentRequestsHeldForInput` lists every queued launch id while a viewer holds and nothing is on screen, whatever the input clock says, so the heartbeat lease keeps the host from approving it. A launch/secret request already on screen gives its turn back when a viewer opens (it draws below the viewer, so it is hidden either way): it is queued, held, and re-armed in full when it shows again (`markAgentRequestShown` after a hold).
- **The lone "Branch merged" offer** carries `waitsForViewer` (`CompletionOfferDialogHost`). ConfirmHost skips it while a viewer holds (`useViewerHoldsUnsolicitedDialogs`) unless it was already on screen; it still opens at once otherwise and still keeps the agent stack behind it. A dialog the user asks for inside the viewer goes ahead of it.
- **Agent-driven auto-open never covers a dialog.** `dev3 show-image` / `show-artifact` for the task on screen fall back to their toast while an unsolicited dialog holds the turn (`unsolicitedDialogOnScreen`).
- **Toasts are not suppressed.** They take no focus, answer nothing and leave on their own, and the viewer's own feedback (copy, save, delete) uses the same stack, so muting it would hide the viewer's own results.
- The CLI's 3 s hint now also names the viewer as a reason no dialog is up yet.

## Risks
A user who leaves a viewer open and walks away holds launch requests until the page stops beating (closed, frozen, or a backgrounded window whose timers are throttled past the 10 s lease); then the old absent-user rule applies. The CLI still stops waiting after its 10 minutes; the request stays pending in the app as with any late answer. No in-viewer "N waiting" hint was added: the card bell remains the signal.

## Alternatives considered
Raising the launch/secret modals to `z-[90]` so they stay visible over a viewer: `ConnectProviderModal` and `RecommendedUpdateModal` (`z-[80]`), opened from inside the launch dialog, would then draw beneath it. Marking the lone merge offer `agentInitiated`: it would join the agent stack and wait out the quiet window, which the merge flow deliberately skips. A second queue owned by the viewers: two ordering rules for one screen.
