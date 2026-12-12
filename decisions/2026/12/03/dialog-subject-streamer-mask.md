Partly superseded on 2026-12-04 by `decisions/2026/12/04/dialog-text-streamer-mask.md`: the launch request's reason note, prompt and window, and the merge branch name are masked now. The launch request's requester line and reason also follow the asking task's board; h0x91b/dev-3.0#2490 does not cover launch requests.

# The dialog subject card masks a sensitive board itself

## Context
`TaskDialogSubjectCard` is the task card in every task-lifecycle dialog: agent completion, cancel and reset, the merge completion offer, and the agent launch request. Those dialogs can open while the user is on another board, so they can be about a task on a sensitive board. The card had no masking, and `ConfirmOptions.info` carried no project id, so a dialog could not tell which board its card was about.

## Decision
The card takes an optional `projectId` and calls `useProjectPrivacy().maskClass(projectId)` itself. The blur goes on the board name, the title, the overview and the label row. The seq and the priority badge stay readable: they say nothing about the board and they tell the user which request this is. `ConfirmOptions.info` gains `projectId`, and `taskDialogInfoFromSubject` takes it as a required argument, so every wire-built card carries it, the title-only fallback for an old push included. The launch dialog passes `request.projectId`.

The card reads the privacy state through the hook, so it re-masks when streamer mode or a board's sensitive flag changes while the dialog is open.

## Risks
The task menu's restart and hibernate confirms build `info` by hand, and they pass `task.projectId` too: the global sidebar lists every board's tasks, so its menu can reach a task on a locked board. The task header and session hook confirms pass no project id. They act on the open task, and a locked board cannot be entered. The card and, in confirm dialogs, the agent's reason note are masked: `ApprovalReasonNote` takes the target's `projectId`, and a sensitive target blurs both its caption and its text. Other text in these dialogs still shows unmasked: the launch request's reason note, prompt and window, and the merge dialog's branch name. The requester line is handled separately (h0x91b/dev-3.0#2490).

## Alternatives considered
- A `masked` flag computed by each caller: every call site would have to remember it, and the flag would freeze at the time the dialog opened.
- A `projectId` on the wire `TaskDialogSubject`: every request type already carries `projectId` next to the subject, so it would duplicate it.
