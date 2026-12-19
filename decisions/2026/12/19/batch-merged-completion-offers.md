# Several merged-branch offers share one checklist

## Context
With the Dialog completion style, every "branch merged → is the task complete?" offer opened its own `confirm()`, and `ConfirmHost` queued them: 17 tasks merged overnight meant 17 modals clicked through in a row.

## Decision
`CompletionOfferDialogHost` keeps a lone merge offer in today's single dialog, but once two or more merge offers ask in the dialog they move into `MergeCompletionBatchModal`, which stays until its last row is answered (it never shrinks back into the single dialog under the pointer). A lone offer waits `MERGE_SETTLE_MS` first, so one poll's burst opens as a list. If the single dialog is open when a second merge lands, it closes unanswered as soon as the list is on screen; the list takes a free unsolicited-dialog turn without the quiet wait (`waitForQuiet: false`), as the single dialog never waited either, and drops clicks for `MERGE_BATCH_ARM_MS` after it appears. Rows present when it opens start ticked; later ones start unticked and marked New, like `AgentBatchRequestModal`. Complete answers ticked rows `true` and the rest Not now; `I'll complete it myself` is per row, in its menu. The frame, aside bar and expand button are shared with the agent batch (`BatchDialogParts.tsx`). One chime: `startCompletionSoundBatch` groups the completed task ids, the first completion plays locally and the rest claim it (`claimTaskCompletionSound`); when the UI cannot play, every move carries the same `soundBatchId` and the backend chimes once (`emitTaskSound`, `decisions/2026/12/16/batch-agent-approvals.md`).

## Risks
Late rows start unticked, so Complete answers a row that arrived seconds before the click with Not now; the footer says so. Agent completion asks are not batched: they carry an agent's identity and a destructive answer.

## Alternatives considered
Folding merge rows into `AgentBatchRequestModal` (its rows are server requests answered over RPC, with agent identity, countdowns and unsaved-work checks; a merge offer is a renderer promise). Paging merge asks like the agent confirm stack (still one decision per task, the complaint itself). Applying Not now only to ticked rows and leaving the rest open (two clicks for the common case).
