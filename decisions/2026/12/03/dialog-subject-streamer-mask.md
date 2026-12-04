# The dialog subject card masks a sensitive board itself

## Context
`TaskDialogSubjectCard` is the task card in every task-lifecycle dialog: agent completion, cancel and reset, the merge completion offer, and the agent launch request. Those dialogs can open while the user is on another board, so they can be about a task on a sensitive board. The card had no masking, and `ConfirmOptions.info` carried no project id, so a dialog could not tell which board its card was about.

## Decision
The card takes an optional `projectId` and calls `useProjectPrivacy().maskClass(projectId)` itself. The blur goes on the board name, the title, the overview and the label row. The seq and the priority badge stay readable: they say nothing about the board and they tell the user which request this is. `ConfirmOptions.info` gains `projectId`, and `taskDialogInfoFromSubject` takes it as a required argument, so every wire-built card carries it, the title-only fallback for an old push included. The launch dialog passes `request.projectId`.

The card reads the privacy state through the hook, so it re-masks when streamer mode or a board's sensitive flag changes while the dialog is open.

## Risks
Confirm dialogs that build `info` by hand with only a title (the task menu, the task header, the session hook) pass no project id. They act on a task the user has open, and a locked board cannot be entered, so they never show a sensitive board's task. The dialog's own title and message are not masked here; the requester line is handled separately (h0x91b/dev-3.0#2490).

## Alternatives considered
- A `masked` flag computed by each caller: every call site would have to remember it, and the flag would freeze at the time the dialog opened.
- A `projectId` on the wire `TaskDialogSubject`: every request type already carries `projectId` next to the subject, so it would duplicate it.
