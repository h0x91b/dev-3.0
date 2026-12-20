# Bulk start and wake ask one launch dialog at a time

## Context
`batch-agent-approvals` put every request of one bulk CLI call into one checklist dialog, starts and wakes included. For a start that meant each task launched with whatever agent its row suggested: no harness, config or account choice per task, and one click on "Start N tasks" set every agent running at once. The user rejected it: a bulk start could spend all credits and rate limits in one go, with no natural slow-down.

## Decision
- **CLI** (`src/cli/bulk.ts`): `BulkOptions.approval` is now `"batch" | "one-by-one"`. `task move --task a,b --status <active>` from inside a task and `task wake --task a,b` from inside a task run `one-by-one`: one row at a time, so the next request is only sent once the previous one is answered. Each row carries `queuePosition: { index, size }` instead of a batch marker. Completed/cancelled/todo moves and hibernate stay `batch`. Exit codes are unchanged: a declined row is that row's decline, the rest go on, mixed = 56.
- **Server**: `task.move` (launch path) and `task.wake` pass `approvalQueuePositionField` (`src/shared/approval-batch.ts`) instead of `approvalBatchField`; `requestAgentLaunchApproval` and `resumeCliAgent` no longer take a batch at all. Only hibernate still sends `batch` on a launch-kind request.
- **Renderer**: `AgentLaunchRequestModal` shows "Task N of M in this request" beside the agent badge; the reason note is unchanged. `batchActionOf` returns null for any launch-kind request that is not a hibernate, so `addBatchRow` refuses it and it falls back to its single dialog. The batch dialog's start and wake copy, its per-row agent name and its launch choice are deleted.

## Risks
A bulk start now blocks the CLI for up to N times the single launch wait (the per-row timeout is unchanged), so a long list belongs in a background command. An unanswered launch dialog still approves itself after its countdown, but one task at a time, so an unattended list launches at that pace rather than all at once. There is no "decline the rest" button: stopping the queue means declining each remaining dialog, or killing the CLI call.

## Alternatives considered
Adding a per-row agent/account picker to the checklist: it would rebuild the launch dialog inside a list and still launch everything with one click. Issuing all requests at once and letting the paged stack show them one by one: every request would count down in parallel and the user could not stop the call between tasks.
