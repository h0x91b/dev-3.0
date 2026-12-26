# Task Watch wake: event-driven, delivered-once notices to opted-in coordinators

Superseded in part on 2026-12-26 by `decisions/2026/12/26/everything-but-tab-steers.md`: a dev3 Agent coordinator is told during its turn too.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/coordinator-obligations-digest.md`: a due next check now waits for a snooze to end and is silenced by a hold on the user, the due timer sleeps in chunks, a turn's end re-evaluates, and a failed hand-over is retried a few times.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/ask-user-async-by-default.md`: an open `ask_user` question no longer holds a wake back from a dev3 conversation; a parked approval and a stopped queue still do.

## Context

Coordinators lose track of children whose agent stopped, that sit in review without a report, or whose PR merged while the task stays open. The brief ruled out periodic model calls, GitHub polling, launching or waking agents, automatic lifecycle moves, typing into prompts and repeated reminders.

## Investigation

- Every relevant fact already lands in tasks.json: the agent-exit probe (`agentExitedAt`), the status hooks, the PR poller's cache and harness turns. `data.onBoardChanged` fires after every save, so no new poll is needed.
- `dev3 message`'s held path already refuses to type into a permission menu or question picker (#2342), or over the user's line (#1495). When the message is addressed to the task, it binds the main agent and re-checks it at release (#1809).
- A harness inbox never drains while `ask_user` or a parked approval batch waits (`HarnessConversations.drain`).
- Background schedulers run in one app process only (`startClockJobs` yields to peers).

## Decision

- Pure rules live in `src/shared/task-watch-wake.ts` (`decideWake`). Only these kinds wake a coordinator:
  - an agent exit with a probe timestamp, or a launch failure, and only In Progress, never a PR-review task;
  - review-ready with no report to the parent since entering the column (2 min grace);
  - pr-merged-open: 2 min grace, not with manual completion, not when the parent has its own PR watch on that PR;
  - a due next check.

  Snooze and a hold on the user or someone else silence events (a due next check still fires, as in `needsAttention`); mute, ack and closed are respected. At most 8 events go in one notice; the rest are left for the next one and are not recorded. A parent hears at most once a minute.
- The engine (`src/bun/task-watch-wake.ts`) debounces board and memory changes (3 s quiet, 20 s ceiling). It keeps one timer, armed for the earliest due moment, and never runs a periodic tick. It runs a reconcile pass at startup.
- The store (`src/bun/task-watch-wake-store.ts`) is a new file per parent, `~/.dev3.0/task-watch/<parent>.wake.json`. It holds the opt-in (default off) and a ledger of what was delivered. Each wake writes the ledger as `sending` before handing over, then settles it, or undoes it on failure.
  - Handled stays separate: it is <seq:3103>'s ack.
  - A non-durable entry (a terminal hold, or `sending`) written by another boot is re-sent once.
- Delivery (`src/bun/task-watch-wake-live.ts`) uses `sendMessageImmediately` with `origin: "dev3"` and `hold: true`. A new `releaseCheck` on that path re-asks whether the parent is still opted in and receivable when a held message is released. On a refusal, including the bound-agent check, the message is dropped and the wake undone.
- A coordinator is told only while idle, never mid-turn or while the user is being asked something:
  - a dev3 conversation needs no live run lock, no `ask_user` question, no parked approval and no stopped queue (all read from disk, so it holds across processes). Enqueued into an idle inbox, the wake starts its turn at once, so nothing waits there for an opt-out to miss;
  - a terminal agent whose last turn hook is `UserPromptSubmit` counts as busy.
- A release-checked message to a native pane another dev3 process owns is refused, not forwarded: the check is a closure and cannot cross the process boundary. The next event tries again.

## Risks

- Delivery is not exactly-once. A crash between typing and settling can repeat one notice, and only once.
- A conversation can turn busy between the last look and the enqueue (milliseconds). The wake then waits in the inbox and opt-out does not recall it.
- A terminal coordinator in another process's native pane hears nothing until that process owns the scheduler or the pane.
- The terminal busy signal is the last hook this process saw. With no hook, the pane hold's quiet window decides.
- Each notice to an idle conversation costs one model turn; `notify on` says so.

## Alternatives considered

- **Periodic sweep of all children**: polls and spends turns on unchanged state.
- **Writing wake state into tasks.json**: every write would fire another board change, and older versions churn the field.
- **Notifying on every actionable condition** (approvals, prompts, Has Questions): those belong to the user, and the coordinator would answer for them.
