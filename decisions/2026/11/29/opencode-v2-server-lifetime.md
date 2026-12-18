# Context

OpenCode V2 TUIs connect to a task-scoped server that must remain available while its terminal outlives dev3. Stopping that server during app quit or update leaves the still-running TUI attached to a dead URL.

# Investigation

The server is launched detached and its password-protected loopback URL, PID, session ID, and owned launch scripts can be recorded in a private task-scoped temp file. On reconnect, dev3 can verify the PID and authenticate against the saved endpoint before reclaiming ownership; app quit must not tear down task terminals' servers.

# Decision

`src/bun/opencode-server.ts` persists owner records with mode `0600`, validates their task/session/path/endpoint, and adopts a live server by authenticating to `/api/info`. On POSIX, an unreachable endpoint or non-authentication response discards stale ownership; HTTP 401/403 preserves the record and fails closed. Desktop and headless quit leave these servers running and perform synchronous best-effort cleanup without blocking on server verification; pane, task, and terminal teardown still stop them and remove their records. Tmux reconnect adopts the recorded sessions before attaching, while native panes retain the same external lifetime until their teardown callback.

# Risks

A malformed owner record may prevent dev3 from reclaiming that server, although it does not affect the still-running TUI. Discarding stale ownership on POSIX can leave an unrelated process untouched, which is preferable to letting a stale PID prevent task teardown.

# Alternatives considered

Starting a fresh server on reconnect cannot recover sessions stored by the old server, so adoption is required for exact-session continuity. Stopping servers on quit was rejected because task terminals deliberately outlive the app; leaving them unmanaged forever was rejected because pane and task teardown must reclaim their processes and private launch scripts.
