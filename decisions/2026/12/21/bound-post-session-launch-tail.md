# Bound the launch steps that run after the agent's session exists

## Context

A tmux launch logged `launchTaskPty DONE — PTY session created`, then its next task write, and nothing after: no `Port env vars set`, no `Lifecycle preparation effect finished`. The agent worked for 29 minutes while the card, the CLI and the handoff all said "Preparing / Launching terminal", the handoff gave up as never-ready, and the only way out offered was Cancel preparation, which killed the working agent. A second way to the same harm: `setTmuxSessionPortEnv` passes `bestEffort`, which swallows `TmuxError` but not `TmuxTimeoutError`, so one slow `set-environment` failed the launch and the failure path tore the running agent down.

## Investigation

Every await in that tail is bounded on its own (tmux runs at 10 s, the tasks.json lock at 3 x 5 s), yet the launch never returned. The app log shows project-wide lock contention in the next minutes (timeouts, a stale-lock break at 10 s age), but it cannot prove which await of this launch stalled. So the fix does not depend on naming it.

## Decision

`launchTaskPty` (`src/bun/rpc-handlers/tmux-pty/task-launch.ts`) runs everything after the session exists through `runPostSessionTail`: binding the main pane, clearing a superseded launch failure, the port env, the Operations shell split. Each step is non-fatal and the whole tail has one 30 s budget (`POST_SESSION_TAIL_BUDGET_MS`); past it the launch returns, so preparation completes, and the remaining steps finish in order in the background. A late pane bind or failure clear writes nothing onto a card that is back in To Do or terminal (`launchStillOwnsTask`). OpenCode's pane binding and brief stay inside the launch, because they commit it and their failure rolls it back.

Each launch also takes a generation token (`src/bun/task-launch-generation.ts`). A newer launch of the same task takes the next one, and the executor's `destroyTaskPty` (every Cancel and teardown) retires the current one. A tail step whose token is stale is skipped, and the pane bind checks it under the task lock. So launch A, finishing late, cannot bind its pane over launch B's, set port env, add a shell or stop anything.

The write that marks a prepared task running (`persistColumn` with `retry`) has a 20 s time box and is retried twice, after 1 s and 3 s. It goes through `updateTaskWith` and lands only while the stored card still prepares that run (`expectedRunId`), so a late attempt never writes onto a newer run, a To Do card or a running one. From the moment `launchTaskPty` reports the agent's session confirmed and the launch committed (`onAgentStarted`, before the post-session steps), the executor records the run's success (`src/bun/lifecycle/launched-runs.ts`). So Cancel preparation never stops that agent, even before its save has started. While that save is stuck:
- after the first failed attempt the card is pushed as it will be saved, so its terminal opens;
- if all three fail, the compensation `preparedPersistFailed` (never `preparationFailed`, which tore the agent down) badges once and dispatches the recorded success again after 15, 30, then 60 s, until it lands or the run stops being current;
- `cancelTaskPreparation` saves that success instead of cancelling, and refuses with guidance if the store still fails. Stopping the agent takes an explicit move to Cancelled, whose teardown forgets the run.

## Risks

A step that finishes after the budget lands after the card already shows running; the pane id may arrive a little later than the first hook that needs it (hooks capture it too). A token is in memory only. A step already running when its token goes stale finishes; only the steps after it are skipped. The pushed "running" card is ahead of the store: a later push of the stored card shows Preparing again until a save lands. The record is in memory, so after a restart boot reconciliation (`bootTransition`: preparing with a live terminal becomes running) takes over. If the resave lands only through a late attempt, the effects after the save (column agent, status notification) do not run for that start.

## Alternatives considered

A watchdog in the lifecycle executor that declares success once the session exists: needs the session flag threaded out of `launchTaskPty` and still leaves the tail's throws fatal. Making each step individually time-boxed: the stall could be in any future step too. Cancelling stuck preparation without killing the terminal: does not stop the card from lying for half an hour.
