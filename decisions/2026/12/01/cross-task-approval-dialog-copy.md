# Approval dialogs name the task that asked

## Context
A completion or cancellation asked by another task's agent (a coordinator closing a task it delegated) opened the same dialog as the task's own agent: "The AI agent working on this task reports it is fully done". The only hint was the "Reason from task #N" caption, which exists only when `--reason` was given. For a To Do target the dialog also threatened to destroy a worktree and session the task never had.

## Decision
`requestDestructiveApproval` (`src/bun/cli-socket/approvals.ts`) resolves the asking task from `sourceTaskId` for every ask, not only when a reason is given, and stores it as the dialog's existing `requester` field, so `dev3 approvals list` shows it too. The dialog also gets `notRunning` (status outside `ACTIVE_STATUSES`) and `nothingToDestroy` (not reset, `!taskNeedsReset(task)` and no attached repo in the task folder: approving only moves the card). The replay lists carry all three.

The requester also carries its board's name and `sameBoard`, because seqs are per board: "#3" from another board names a different task than "#3" here. With a requester, the completion and cancellation dialogs use their own title and intro, and always name a board: "Task #7 asks to complete task #12 on dev-3.0" with "...from task #7 "Coordinate" on the same board...", or "Website #3 asks to complete dev-3.0 #12" with "...on the Website board..." (`src/mainview/utils/approvalRequester.ts`). The effect paragraph is a separate string, so it can be replaced by "nothing is deleted" when `nothingToDestroy` holds. In that case the cancel dialog's confirm drops "and delete work", and the completion dialog for a task with no terminal view says "Keep the task" instead of "Keep session". The inline completion bar and the bell use "Task #N reports this task is done", with the board only when it is another one, since the bar sits on the target task.

Reset keeps its copy: it already says "A dev3 command, usually an AI agent, asks", and its wording assumes a task that owns a session or a worktree.

## Risks
The own-agent intro is unchanged for asks with no `sourceTaskId` (a user typing `dev3 task move` outside any task), so that case still reads as the task's own agent asking. Its effect paragraph and confirm button still follow `nothingToDestroy`, so the body and the button never disagree about what is deleted.

## Alternatives considered
Only rewording the reason caption: leaves reason-less asks unattributed. Leaving the asking task's title to the reason caption: an ask with no `--reason` has no caption, so the body names the task itself. Asking on the requesting task's bar instead of a modal: a behaviour change to where approvals appear, out of scope for a copy fix.
