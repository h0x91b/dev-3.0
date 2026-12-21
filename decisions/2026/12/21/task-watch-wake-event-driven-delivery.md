# Task Watch wake: event-driven, delivered-once notices to opted-in coordinators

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

## Risks

- Delivery is not exactly-once. A crash between typing and settling can repeat one notice, and only once.
- A wake already queued in a conversation inbox is not recalled by opt-out; the user sees it in the tray.
- On native panes owned by another process, the release check may not run (closure forwarding).
- Each notice to an idle conversation costs one model turn; `notify on` says so.

## Alternatives considered

- **Periodic sweep of all children**: polls and spends turns on unchanged state.
- **Writing wake state into tasks.json**: every write would fire another board change, and older versions churn the field.
- **Notifying on every actionable condition** (approvals, prompts, Has Questions): those belong to the user, and the coordinator would answer for them.
