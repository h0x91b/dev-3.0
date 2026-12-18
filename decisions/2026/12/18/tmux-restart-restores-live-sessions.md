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
with saved panes whose agent had not exited; tasks already hibernated, drafts and tasks preparing
or shutting down are left alone. It hibernates all of them at once with `hibernateTask`
(`forTerminalRestart`: the Hibernate button minus its worktree reaper, so an IDE terminal or a
hand-started dev server survives, as with a plain kill-server), stops the server, then wakes them
in the background through `resumeTaskSession` with `refuseLive` + `refuseFresh`
(`dev3 task wake --resume` without a dialog: the click on Restart is the consent), two at a time
with a 1.5 s pause, coordinators first. A woken AI Review card that hibernation parked in Has
Questions goes back (`moveTask` guarded on Has Questions), which restarts its review agent: a resume
never brings column-agent panes back. An In Progress card stays in Has Questions: its agent wakes
idle at a prompt with its turn cut off, and "Agent is Working" would be a lie. If `kill-server` fails, the parked
tasks are woken on the old server and the error still reaches the user. One restart runs at a time
until its last wake-up (10 minutes at most, so a hung wake-up cannot lock the button for good),
and the button is busy meanwhile. One `cliToast` reports "N of M" and names
every task that did not come back and why; a failure never stops the rest.

Hibernating first was the user's call: each agent gets its graceful exit instead of dying with the
server, keep-alive leaves a hibernated task alone, and a task the restore never reaches (dev3 quit,
a refused resume) stays Hibernated with its Wake button instead of dead but not hibernated, which
no button explains. `TmuxServerPill` is icon-only at every width; the tooltip keeps the words.

## Risks

- Hibernation releases the task's ports, so a woken agent may get other `DEV3_PORT*` values than
  its conversation remembers; dev servers are not restarted (they were not before either).
- All targets hibernate at once, as asked; only the wake-ups are throttled.
- A woken In Progress card waits in Has Questions until the user (or a coordinator) prompts it.
- Liveness is the board's `agentExitedAt` marker, not a process probe: a stale marker can skip a
  task, which then needs the usual Resume Session.
- Failure reasons in the summary toast are the backend's English messages in every locale.

## Alternatives considered

- **Kill, then resume without hibernating** (this PR's first version): no graceful exit, and a
  task the restore missed was left neither live nor hibernated.
- **Renderer drives the resumes**: stops when the tab closes and repeats in every remote tab.
- **Await the restore inside the RPC**: bounded by the 2-minute RPC timeout on a big board.
- **`dev3 agent resume` per task**: an approval dialog per task, the exact pain reported.
- **Keep the label on wide headers**: the warning is rare and the tooltip already explains it.
