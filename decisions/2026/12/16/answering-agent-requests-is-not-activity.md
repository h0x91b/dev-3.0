# Answering an agent's request is not user activity

## Context
Unsolicited dialogs wait for 15 s without a key or click (`decisions/2026/12/14/hold-unsolicited-dialogs-until-idle.md`). The click or Enter that answered a launch request counted as such input, so when five tasks asked to start, each dialog appeared 15 s after the previous one was answered. The stacked confirm dialog (`decisions/2026/12/16/stack-agent-requests-in-one-dialog.md`) avoided this only for completion/cancel/reset asks. The user ruled that answering these dialogs is not activity; working in a task still is.

## Decision
- `src/mainview/user-input-activity.ts` keeps two clocks: `lastDeliberateInputAt` (any key or click) and `lastWorkInputAt` (keys and clicks that are not answering an agent's dialog). `msUntilUserIdle` (the turn gate) reads the work clock, so the next queued request opens as soon as the previous one is answered.
- `components/AgentRequestDialogScope.tsx` wraps every ask dialog: in `App.tsx` the launch, secret and auto-hibernate hosts, in `ConfirmHost` agent-initiated confirms (completion offers and the complete/cancel/reset asks come through there). It sets `data-agent-request-dialog`, which the window listener skips. Pickers the launch dialog portals to `body` (`Select`, `PriorityPicker`, account menus) are outside its DOM, so `useOverlayLayer` stamps the same marker on any panel it registers inside a scope (the scope provides a context). That works at DOM level, so it holds even for a key a window-level handler stops before React (Escape closing a picker). As a fallback for portals that are not overlay layers, the scope's React capture handlers call `noteAgentRequestInput`, which restores the clock the same native event moved. A new ask dialog (a batch approval) wraps itself the same way.
- Some input through a dialog is work all the same and calls `noteWorkInput()`: a character key the keyboard guard swallows as typed blind (before arming, at a button, held). A swallowed Enter, Escape, Tab or Space is someone answering in a hurry, not work: a blind `cmd<Tab><Enter>` burst is still caught by its characters, and opening a task from it (`openTaskBySeq`, the confirm stack's `onSubjectOpened`), so the stack still stays hidden until the user is quiet in that task.
- `agentRequestsHeldForInput` reads the any-input clock while a confirm stack is on screen, so answering the stack still keeps launches queued behind it from approving themselves.

## Risks
A user who answers a dialog and starts typing in a terminal within the same instant can get the next queued request; it is a request they were already working through, and the guard's 700 ms quiet arming still drops their first keys. The scope is opt-in: an ask dialog without it behaves as before (its answers delay the next request), which fails safe.

## Alternatives considered
Moving launch and secret requests into the `ConfirmHost` stack: a large refactor of two bespoke modals, overlapping the batch approval dialog built separately. Ignoring all input while any unsolicited dialog owns the turn: would also drop blind typing that lands on the dialog, which is exactly what the 15 s gate protects against.
