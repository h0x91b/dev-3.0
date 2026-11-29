# Every window of a task session carries the pane-exited hook

## Context
`dev3 agent spawn --window` puts an agent alone in its own tmux window. When that agent exits, its `sessionState.panes` entry must go, and the signal for that is tmux's `pane-exited` hook (a window hook). With the hook only on the first window, the dead entry stayed forever.

## Investigation
Reproduced on tmux 3.6a with private sockets. `server_destroy_pane` in `server-fn.c` calls `notify_pane("pane-exited")`, then removes the pane and kills the window when it was the last pane. `notify_insert_hook` in `notify.c` runs after that, finds the saved state invalid and falls back to `cmd_find_from_nothing`: the hook is looked up in the CURRENT window of the best session, which may carry no hook or belong to another task's session (the session name baked into the hook URL is then wrong too). Sources: https://github.com/tmux/tmux/blob/3.6a/server-fn.c and https://github.com/tmux/tmux/blob/3.6a/notify.c. `after-new-window` misses windows made by `break-pane` (prefix+!).

## Decision
`installPaneExitedHooks` (`src/bun/pty-server.ts`), run from `configureTmux`, sets a session-level `window-linked` hook whose command is `set-hook -w pane-exited <hook>`, so any window that appears (new-window, prefix+c, prefix+!, break-pane) gets the window hook, and it backfills every existing window. `routePaneExited` (`task-launch.ts`) also reconciles the other tasks that record the exited pane id, only if they are active, awake and on the same tmux socket. `spawnAgentInTask` (with `--window`) and the tab branch of resume (`resume.ts`) refresh the session's hooks right before opening a window, because a surviving session may not have been reattached since an app restart. `src/bun/__tests__/pane-exit-e2e.ts` runs real tmux: prefix+c and prefix+! bindings through a control-mode client, a pre-existing window, and stale hooks.

## Risks
Pane ids are per tmux server and restart from `%0`, so routing by pane id can touch an unrelated task; the active/awake/same-socket filter and the idempotent reconcile bound that. A session nobody reattached and no CLI command touched keeps hooks that point at a previous app's port until the next spawn or reattach. The hook text is stored verbatim by `set-hook`, so a change to its quoting needs the e2e.

## Alternatives considered
- Install the hook after each window-creating code path: missed windows the user opens with prefix+c, the status-bar "+" and prefix+!.
- `after-new-window` instead of `window-linked`: does not fire for `break-pane`.
- A global (`-g`) hook: the tmux server is shared by every dev3 version and instance on the machine, so one app would receive the others' exits.
- Refresh all task sessions at app startup: several app instances can share one socket, and a guest instance would take over the primary's hooks and leave them on a dead port when it quits. Deliberately not done.
