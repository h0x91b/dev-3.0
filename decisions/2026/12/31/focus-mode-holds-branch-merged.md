# Focus mode and immersive fullscreen hold merged-branch notices and offers

## Context

Users with Focus mode enabled still received "Branch of task … was merged" popups. `pushEffect` (`case "branchMerged"` in `src/bun/lifecycle/executor.ts`) pushed `"branchMerged"` directly to the renderer without consulting `isNotificationSuppressed()` or `isProjectSilenced()`, and the renderer's 15-second info-panel poll (`prepareMergeCompletionPrompt`) and reconnect replay (`listPendingMergeOffers`) could also surface merged-branch toasts or offers during Focus mode.

## Decision

Route every `"branchMerged"` push through `pushBranchMerged` in `src/bun/rpc-handlers/shared.ts`, holding **both** passive notices (`noticeOnly`, when `suggestCompletingTasksAfterMerge` is off) and merge completion offers (Dialog modal or "On the task" bell + toast) while `isNotificationSuppressed()` is true (Focus mode or immersive fullscreen). Unlike agent approval requests, a merge detection has no waiting CLI process or timeout; holding offers avoids popping a modal or ringing a bell over Focus mode or immersive terminal fullscreen, and `MergeCompletionBatchModal` already batches multiple offers cleanly at flush.

- `pushBranchMerged` drops events for silenced sensitive projects (`isProjectSilenced`) without queueing, deduplicates by `taskId` while queued, and delivers once when the last suppression source ends.
- `flushQueuedNotifications` re-checks `isProjectSilenced` (in case streamer mode was turned on during Focus mode) and skips completion offers absorbed by an agent completion ask (`completionAskAbsorbsMergeOffer`).
- `dropQueuedBranchMerged(taskId)` runs on task completion/cancellation (`persistTerminalTask`), deletion (`deleteTaskRecord`), reset (`persistResetTask`), runtime teardown (`clearTaskRuntime`), merge prompt resolution (`mergePromptResolved`), and `clearMergeNotification`, so closed, deleted, or settled tasks never surface at flush.
- `listPendingMergeOffers` returns `[]` while `isNotificationSuppressed()` is true and skips silenced projects, preventing reloads from bypassing the hold. Non-forced `prepareMergeCompletionPrompt` calls queue via `pushBranchMerged` and return `shouldPrompt: false, shouldNotify: false` while suppressed; explicit user refresh (`force: true`) still shows immediately.

## Risks

A merge completion offer persisted before an app restart while Focus mode is on at startup will not replay on connect until a reload after Focus mode ends (matching other backend-queued Focus mode notifications that are in-memory only).

## Alternatives considered

Holding only `noticeOnly` pushes was considered because the user report was triggered with `suggestCompletingTasksAfterMerge = false`, but leaving completion offers unheld would still pop modals or bells/toasts during Focus mode and immersive terminal fullscreen.
