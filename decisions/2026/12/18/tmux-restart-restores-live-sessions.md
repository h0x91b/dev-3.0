# Restart terminals hibernates the live agents, then wakes them, and the warning is a "!" icon

## Context

The stale-tmux-server warning (`decisions/2026/12/11/stale-tmux-server-pill.md`) was a labelled
pill on wide headers, and its restart only killed the server: the toast said "Open a task to
resume it". On 2026-12-18 that left the user opening every task, coordinators on other boards
included, to click Resume Session; a coordinator's `dev3 agent resume` raced those clicks and came
back `already-running`. The warning itself is rare, so a labelled pill cost header room for nothing.

## Investigation

The app log for that restart shows the CLI path works: each `dev3 agent resume` raised a launch
approval, and the one that "failed" had been resumed by hand while its dialog was open. The
coordinator confirmed afterwards that sequential `dev3 agent resume` restores the exact
conversation. A killed task is neither hibernated nor live, so `task wake` and `task hibernate`
both refuse it. Resume itself was never the problem; nobody called it for the user.

## Decision

`restartTmuxServer` (`src/bun/rpc-handlers/settings-config.ts`) lists the task sessions before
`kill-server` and picks, via `tasksToRestore` (`src/bun/tmux-restart-restore.ts`), each active task
with saved panes whose agent had not exited; tasks already hibernated and drafts are left alone.
It hibernates all of them at once with `hibernateTask` (the Hibernate button), stops the server,
then wakes them in the background through `resumeTaskSession` with `refuseLive` + `refuseFresh`
(`dev3 task wake --resume` without a dialog: the click on Restart is the consent), two at a time
with a 1.5 s pause, coordinators first. One `cliToast` reports "N of M" and names every task that
did not come back and why; a failure never stops the rest. The RPC returns `restoring` once the
server is down, so the 2-minute RPC timeout never bounds the wake-ups. Hibernating first was the
user's call: each agent gets its graceful exit instead of dying with the server, keep-alive leaves
a hibernated task alone, and a task the restore never reaches (dev3 quit, a refused resume) stays
Hibernated with its Wake button instead of dead but not hibernated, which no button explains.
`TmuxServerPill` is icon-only at every width; the tooltip and accessible name keep the words.

## Risks

- Hibernation parks a working task (`in-progress`, `review-by-ai`) in Has Questions, and waking
  leaves it there until the agent's next turn: its turn was cut off, so that column is honest.
- Hibernation also reaps processes holding the worktree as cwd, as the Hibernate button does;
  the restart confirm is the manual consent that step needs.
- Liveness is the board's `agentExitedAt` marker, not a process probe: a stale marker can skip a
  task, which then needs the usual Resume Session.
- A task that refuses to hibernate is still resumed: `kill-server` ends its terminal anyway.

## Alternatives considered

- **Kill, then resume without hibernating** (this PR's first version): no graceful exit, and a
  task the restore missed was left neither live nor hibernated.
- **Renderer drives the resumes**: stops when the tab closes and repeats in every remote tab.
- **Await the restore inside the RPC**: bounded by the 2-minute RPC timeout on a big board.
- **`dev3 agent resume` per task**: an approval dialog per task, the exact pain reported.
- **Keep the label on wide headers**: the warning is rare and the tooltip already explains it.
