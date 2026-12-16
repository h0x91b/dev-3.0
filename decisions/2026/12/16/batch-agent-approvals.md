# Batch agent approvals: one CLI call, one dialog, every per-task check

## Context
Coordinators change many tasks at once (cancel 19 after a triage, hibernate every idle task). Each `dev3 task move --status cancelled` blocked on its own dialog for up to 10 minutes, so 19 cancels were 19 dialogs with gaps. The paged stack (`stack-agent-requests-in-one-dialog`) shortened the gaps but deliberately refused a bulk accept for requests that merely happen to wait together.

## Investigation
Each approval kind (complete/cancel/reset in `cli-socket/approvals.ts`, launch, hibernate/wake in `cli-session-approval.ts`) is a per-task agent request carrying its own checks: already finished, self-completion grant, attached-repo consent, reset consent snapshot, voiding when the run ends, parking the asking agent. A server-side "batch" method would have had to re-implement all of them. Spawning one CLI process per task would reuse them, but each `dev3` process is ~90 MB RSS and approval rows block for minutes.

## Decision
- **CLI** (`src/cli/bulk.ts`): `--task a,b,c` (repeatable) and `--tasks-from <file|->` select tasks on `task move|hibernate|wake|update`, `note add`, `label add|remove|set`. The bulk runner calls the **single-task command itself** once per task, in-process, inside an `AsyncLocalStorage` row scope; while it runs, `process.stdout/stderr.write` and `process.exit` are routed into that row (an exit becomes a `RowExit`) and restored afterwards. So a bulk call cannot skip a check a single call makes — there is no second implementation. Rows that may ask the user run all at once; others at most 6 at a time. Exit: 0 when all succeeded, the shared code when every row failed the same way (Decline all → 6/22), else `CLI_EXIT_CODE_BULK_PARTIAL_FAILURE` (55).
- **Wire**: a row that asks adds `batch: { id, size, index }` to its ordinary request (`src/shared/approval-batch.ts`, validated and bounded server-side). The server only passes it through into the pushed and replayed dialog payloads; nothing else changes.
- **Renderer**: requests carrying a batch id go to `agent-batch-requests.ts` instead of their single dialog, and `AgentBatchRequestModal` shows them as one checklist under the same unsolicited-dialog turn and keyboard guard. Each row runs the same `getUnsavedWork` check the single dialog runs; rows with unsaved work, a failed check, or that arrived after the dialog opened start **unticked**; Approve is gated until every check settles; Decline all is autofocused. Each row is answered over its own RPC (an excluded row is a decline), and launch rows start with the row's suggested agent (what an unwatched auto-approval would launch) and hold their countdown on first touch.

## Risks
The stdout/exit routing is process-global for the duration of a bulk call: a write from code outside any row (none today) passes through untouched, but a future single path that swallows exceptions around `exitError` would hide a row's exit. A batch launch offers no per-task agent picker — the dialog says to decline and start one by one for that. Approving N destructive rows is one click; the per-row check, unticked-by-default warnings and the danger styling are the mitigation.

## Alternatives considered
A server-side `task.requestBatch` (one request, N moves): duplicates every per-task guard and its tests. One child CLI per task: exact reuse but ~90 MB each while blocked. Folding batches into the paged stack: still N decisions, which is what the coordinator explicitly bundled away.
