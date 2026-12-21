# Bound the launch steps that run after the agent's session exists

## Context

A tmux launch logged `launchTaskPty DONE — PTY session created`, then its next task write, and nothing after: no `Port env vars set`, no `Lifecycle preparation effect finished`. The agent worked for 29 minutes while the card, the CLI and the handoff all said "Preparing / Launching terminal", the handoff gave up as never-ready, and the only way out offered was Cancel preparation, which killed the working agent. A second way to the same harm: `setTmuxSessionPortEnv` passes `bestEffort`, which swallows `TmuxError` but not `TmuxTimeoutError`, so one slow `set-environment` failed the launch and the failure path tore the running agent down.

## Investigation

Every await in that tail is bounded on its own (tmux runs at 10 s, the tasks.json lock at 3 x 5 s), yet the launch never returned. The app log shows project-wide lock contention in the next minutes (timeouts, a stale-lock break at 10 s age), but it cannot prove which await of this launch stalled. So the fix does not depend on naming it.

## Decision

`launchTaskPty` (`src/bun/rpc-handlers/tmux-pty/task-launch.ts`) runs everything after the session exists through `runPostSessionTail`: binding the main pane, clearing a superseded launch failure, the port env, the Operations shell split. Each step is non-fatal and the whole tail has one 30 s budget (`POST_SESSION_TAIL_BUDGET_MS`); past it the launch returns, so preparation completes, and the remaining steps finish in order in the background. A late pane bind or failure clear writes nothing onto a card that is back in To Do or terminal (`launchStillOwnsTask`). OpenCode's pane binding and brief stay inside the launch, because they commit it and their failure rolls it back.

## Risks

A step that finishes after the budget lands after the card already shows running; the pane id may arrive a little later than the first hook that needs it (hooks capture it too). If the data layer itself stays wedged, the later `persistColumn` can still fail; that path was not changed.

## Alternatives considered

A watchdog in the lifecycle executor that declares success once the session exists: needs the session flag threaded out of `launchTaskPty` and still leaves the tail's throws fatal. Making each step individually time-boxed: the stall could be in any future step too. Cancelling stuck preparation without killing the terminal: does not stop the card from lying for half an hour.
