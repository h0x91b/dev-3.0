# Hibernating a task takes it out of the working statuses

## Context

A task hibernated in `in-progress` or `review-by-ai` kept that status for good: hibernation keeps the column and a hibernated task refuses every column move. The sidebar showed the "agent working" flow for it (`isTaskAgentless` is false for hibernated tasks on purpose) and the dashboard counted it as working, although its agent, terminal and dev server were gone.

## Decision

`hibernateRequested` and `wakeRequested` in `src/bun/lifecycle/machine.ts` share `parkedColumn`: a task in a builtin `in-progress` or `review-by-ai` column moves to `user-questions` in the same transition; every other status and every custom column stays. Hibernation writes the column through the existing `persistRuntime` effect together with `hibernated: true`. Wake does the same write for data hibernated by an older build, so a woken legacy task lands in `user-questions` as well; a task already outside a working status keeps the plain `persistTaskPatch`. The write goes through `data.updateTask`, so status durations and the movement history record it like any column change. The move skips `notifyStatusChange`, sounds, the questions badge and the column agent on purpose: nothing happened to the task, and an armed send-on-stop draft must not fire into a parked task.

The renderer reads one predicate, `isTaskWorking` (`src/shared/types/task-type.ts`): working status, not draft, not hibernated, not agentless. The sidebar row flow, the dashboard summary counts and the space working counts use it, and the terminal window navigator no longer calls the home window "working" for an agentless task. The other surfaces that read "an agent is working" use the same gates: dashboard rows for parked tasks (hibernated badge or no-agent badge, no status label), the update-restart warning count (`workingTasks`), the tmux restart impact (skips `isTaskAgentExited`), the stalled facet, the period-time hibernated warning, and the rate-limit `awaitingUser` flag.

## Risks

A task hibernated by an older build stays in its working status until it is woken; the predicate hides the false "working" signal meanwhile. An older app version hibernating a task still leaves the old status behind. A hibernated task now sits in Has Questions, so board filters and counts that read that status include it, with the hibernated badge and sort sink as before. A `dev3 pr watch` notice for a task parked into `user-questions` is held until the user's next turn (`agentCanReceive` in the pr-watch runner gates on `user-questions`); accepted.

A task parked into `user-questions` now feeds the "needs you" counts (space header `needsYouCountOf`, needs-me rows), like hibernated `review-by-user` tasks always did; accepted, a hibernated task still waits on the user to wake it.

## Alternatives considered

Render-only: hide the flow and the counts for hibernated tasks but leave the stored status. Rejected: the board column, filters and agent tooling would keep reading a status that is false. A load-time migration of stored hibernated tasks: rejected, it rewrites user state at load time and an older version running side by side would see data it did not write.
