# dev3 task dev servers and scripts run headless, read in an Output tab

## Context

A dev3 task has no terminal and must never start a tmux server (`dev3-task-ordinary-parity.md`). Its dev server and the Scripts menu were hidden, because both opened a tmux window or a native pane. The coordinator's call was design B: keep dev3 tasks terminal-free, with tmux optional as the end goal.

## Decision

- `src/bun/dev3-task-runs.ts` runs each dev server or script as its own process group (`bash -c '{ cmd } 2>&1 </dev/null | dev3 __dev-server-log <log>'`; plain `cat >>` when the CLI is missing, uncapped), with state in `<task folder>/runs/<kind>-<safe name>-<hash>.json` and output in a capped, ANSI-stripped log.
- Stop is a closed terminal's, not a kill: SIGTERM to the group, 3 s to clean up (`docker compose` stops its containers), then SIGKILL (`terminateProcessGroup`). Starts and stops of one run are serialized, so two starts at once cannot leave a group nobody can stop.
- The dev server's wrapper runs with `headless`: no "press any key" (stdin is closed), and it exits with the script's own code, which the run then reports.
- On a dev server Stop, the port-ownership reap spares this app's children: a dev3 task's scripts and its agent's tool calls (harness worker threads) live there, not in a tmux session.
- The dev server keeps the dev-servers.ts machinery (ports, `--wait`, `dev3 dev-server logs/status/stop`) behind a `headless` context flag. Its status reports `backend: "headless"`, and a dev3 task never takes the native-pane path, whatever its identity says.
- The renderer reads the output in a read-only **Output** dock tab (`task-panels/output-panel.tsx`), polled only while it is on screen. Stop is the only action; stdin is closed. Starting a script, or starting or restarting the dev server, brings the tab forward on that run. An agent's start through the CLI does not steal the tab; with several servers, each row of the Dev Server list that has a run record offers Show output.
- **Find bugs stays hidden** for dev3 tasks. Bug Hunter needs extra agents talking in parallel conversations beside the main one, and a dev3 task has exactly one conversation, owned by the harness. It comes back when dev3 can run an independent second conversation.

## Risks

- POSIX only: `assertDev3RunsAvailable` refuses on Windows in words; dev3 tasks there get no dev server or scripts yet.
- A run outlives the app, like a tmux dev server does. A later app re-adopts it only when `lsof` shows the pid working in the run's folder, and checks again right before a stop; an unreadable cwd counts as not the run, so such a run shows as ended rather than risk signalling a reused pid.
- The Output tab follows the dock. On narrow layouts there is none: starting a script says so in a toast, a dev server's output stays reachable through `dev3 dev-server logs`, and a script's only through its log file.
- Run records are never pruned: every script ever run stays in the tab's picker for the life of the task folder.
- On Windows the Scripts and Dev server controls stay visible for dev3 tasks and refuse on click: the renderer knows only its own OS, and hiding by it would hide working controls from a Windows browser driving a macOS host.
- Re-running the setup script is not offered for dev3 tasks; setup still runs once while the task is prepared.

## Alternatives considered

- **A: a side terminal for dev3 tasks.** It is simplest, but it brings back the terminal (and tmux) that dev3 tasks exist to drop.
- **A nested tmux session per run.** It is the same dependency in disguise, and Windows has no tmux.
- **Streaming the output over push messages.** It is lower latency, but it needs a new push channel and buffering. A 1-second poll of a capped tail costs little and only runs while the tab is shown.
