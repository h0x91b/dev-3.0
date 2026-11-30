# Every window of a task session carries the pane-exited hook

## Context
`dev3 agent spawn --window` puts an agent alone in its own tmux window. When that agent exits, its `sessionState.panes` entry must go, and the signal for that is tmux's `pane-exited` hook (a window hook). With the hook only on the first window, the dead entry stayed forever.

## Investigation
Reproduced on tmux 3.6a with private sockets. `server_destroy_pane` in `server-fn.c` calls `notify_pane("pane-exited")`, then removes the pane and kills the window when it was the last pane. `notify_insert_hook` in `notify.c` runs after that, finds the saved state invalid and falls back to `cmd_find_from_nothing`: the hook is looked up in the CURRENT window of the best session, which may carry no hook or belong to another task's session (the session name baked into the hook URL is then wrong too). Sources: https://github.com/tmux/tmux/blob/3.6a/server-fn.c and https://github.com/tmux/tmux/blob/3.6a/notify.c.

## Decision
`installPaneExitedHooks` (`src/bun/pty-server.ts`), run from `configureTmux`, sets a session-level `window-linked` hook whose command is `set-hook -w pane-exited <hook>`, so any window that appears (new-window, prefix+c, prefix+!, break-pane) gets the window hook, and it backfills every existing window. `refreshStalePaneExitedHooks` runs at app startup and in the `--window` preflight of `spawnAgentInTask` and the tab branch of resume, next to a refresh of the target session: tmux runs the hook of its best session, so it re-points every task session of that server whose hook is missing or on a dead port (a bare `GET /pane-exited` answers `ok` on a live instance) and leaves one on this app's port or a live foreign port alone. It takes a session's port from its `window-linked` hook, or from the first window that has a hook when an older app set up only that. `routePaneExited` (`task-launch.ts`) reconciles the tasks recording the exited pane id when they are active, not hibernated and on the same socket, and the HTTP handler reads `pane=` from the raw query (`rawPaneIdParam`) because a decoder turns `%10` into a control character.

## Risks
Pane ids are per tmux server and restart from `%0`, so routing by pane id can touch an unrelated task; the active/not-hibernated/same-socket filter and the idempotent reconcile bound that. A guest instance that quits leaves the sessions it took over on a dead port until the next sweep or spawn, and the 300 ms liveness probe can misjudge a busy instance as dead. While an older dev3 version runs on the same socket, the sweep leaves its live sessions alone, and an older app that receives another task's exit reconciles only the session named in the hook URL; that task's dead entry stays until its own app reconciles it. This is transitional and ends once every instance runs this version. `set-hook` parses the command (one quote layer) but does not expand `#{}` formats, so a change to its quoting needs the e2e.

## Alternatives considered
- Install the hook after each window-creating code path: missed windows the user opens with prefix+c, the status-bar "+" and prefix+!.
- `after-new-window` instead of `window-linked`: does not fire for `break-pane`.
- A global (`-g`) hook: the tmux server is shared by every dev3 version and instance on the machine, so one app would receive the others' exits.
- An unconditional startup sweep of all task sessions: several app instances can share one socket, and a guest instance would take over the primary's hooks and leave them on a dead port when it quits. Rejected; the sweep leaves a live foreign instance's sessions alone.
