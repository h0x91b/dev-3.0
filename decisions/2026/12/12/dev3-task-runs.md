# dev3 task dev servers and scripts run headless, read in an Output tab

## Context

A dev3 task has no terminal and must never start a tmux server (`dev3-task-ordinary-parity.md`). Its dev server and the Scripts menu were hidden, because both opened a tmux window or a native pane. The coordinator's call was design B: keep dev3 tasks terminal-free, with tmux optional as the end goal.

## Decision

- `src/bun/dev3-task-runs.ts` runs each dev server or script as its own process group (`bash -c '{ cmd } 2>&1 </dev/null | dev3 __dev-server-log <log>'`), with state in `<task folder>/runs/<kind>-<name>.json` and output in a capped, ANSI-stripped log. Stop is `killProcessTree` on the group.
- The dev server keeps the dev-servers.ts machinery (ports, `--wait`, `dev3 dev-server logs/status/stop`) behind a `headless` context flag. Its status reports `backend: "headless"`, and a dev3 task never takes the native-pane path, whatever its identity says.
- The renderer reads the output in a read-only **Output** dock tab (`task-panels/output-panel.tsx`), polled only while it is on screen. Stop is the only action; stdin is closed. Starting a script, or starting or restarting the dev server, brings the tab forward on that run.
- **Find bugs stays hidden** for dev3 tasks. Bug Hunter needs extra agents talking in parallel conversations beside the main one, and a dev3 task has exactly one conversation, owned by the harness. It comes back when dev3 can run an independent second conversation.

## Risks

- POSIX only: `assertDev3RunsAvailable` refuses on Windows in words; dev3 tasks there get no dev server or scripts yet.
- A run outlives the app, like a tmux dev server does. A later app re-adopts it by pid plus working directory; a recycled pid with another cwd is treated as dead.
- The Output tab follows the dock, so on narrow layouts, where there is no dock, output is only reachable through `dev3 dev-server logs`.
- Re-running the setup script is not offered for dev3 tasks; setup still runs once while the task is prepared.

## Alternatives considered

- **A: a side terminal for dev3 tasks.** It is simplest, but it brings back the terminal (and tmux) that dev3 tasks exist to drop.
- **A nested tmux session per run.** It is the same dependency in disguise, and Windows has no tmux.
- **Streaming the output over push messages.** It is lower latency, but it needs a new push channel and buffering. A 1-second poll of a capped tail costs little and only runs while the tab is shown.
