# The Repo terminal gets an End session action and a running dot

## Context
Back to Board and the Repo toggle only hide the Repo screen. The shell keeps running as tmux session `dev3-pt-<projectId8>` on the shared `-L dev3` server. Until now the only UI path to `destroyProjectTerminal` was Restart, shown after the shell had already exited. A Repo shell opened hours earlier kept the tmux server alive, so after an app reinstall the server stayed on the old bundle's tmux binary (h0x91b/dev-3.0#2440). The only way out was typing `exit` in every pane.

## Investigation
Thirteen days of one user's desktop logs (2026-11-24 to 2026-12-07) show 10 Repo sessions opened across 5 projects, and no `destroyProjectTerminal` call. The only shells ended in that window ended through `exit`. A Repo shell that keeps running after it is hidden is the normal case.

`destroySession` falls back to `computeTmuxSessionName(key, "task")` when its in-memory map lacks the key, which happens after an app restart. For a `project-<uuid>` key that produced `dev3-project-`, so the kill missed the `dev3-pt-` session.

Other sessions that can outlive their screen: task sessions show on their card, `dev3-dev-*` dev servers have the task's Dev Server control, and `dev3-cl-*` cleanup sessions end with their script. Every `dev3-*` session also appears in the tmux Sessions menu, which can kill it. Only the Repo shell had no sign on the surface that opens it.

## Decision
- The Repo toolbar gets an **End session** button. It reads `getProjectTerminalState`. A pane is busy if its `pane_current_command` is not a shell (`isShellCommand`), or if `ps -o pgid,tpgid` shows the terminal's foreground group is not the shell's own. The second check catches `bash build.sh` and nested shells, which tmux reports as `bash`. If any pane is busy, or its groups cannot be read, a danger confirm names the commands. Then `destroyProjectTerminal` runs, and the view returns to the board. Background `&` jobs behind an idle prompt are not detected and end without a confirm.
- Leaving the screen is one-shot. `destroySession` kills the attached client, and that exit fires `projectPtyDied` too, so the listener ignores the event while End session runs, and nothing navigates after unmount.
- `destroyProjectTerminal` resolves only once tmux stops listing the session (`has-session -t =dev3-pt-<id8>`, exact match) (capped at 2 s, with a `log.warn` on timeout). The caller's next state read is then true.
- `destroySession` maps a `project-` key to the `dev3-pt-` name when the map lacks it.
- When the attached client exits (`projectPtyDied`: every shell exited, the session was killed elsewhere, or the tmux server stopped), the Repo screen returns to the board with a "Repo shell exited" toast instead of showing Restart. Reopening Repo starts the same fresh session Restart would.
- `projectPtyDied` cannot tell a shell that failed to start from one the user exited. An exit within 5 s of a start counts as a failed open (a broken rc file, a bad `$SHELL`, a failed attach): the view stays and shows the error screen. Only a start arms that window. `getProjectPtyUrl` returns `{ url, created }`, and `created` is true only when it called `createSession` and tmux did not already list `dev3-pt-<id8>`. A reattach after Back to Board, or after an app restart emptied the PTY map, gets `created: false`, so a quick `exit` there takes the toast-and-leave path. A death that arrives before `getProjectPtyUrl` answers counts as early, because `createSession` spawns the client before the call returns and a shell such as `/bin/false` can die first. That screen shows only for a failed open, so it reads "Could not open the Repo terminal", shows the error text when there is one, and offers Try again.
- End session and the auto-leave replace the Repo entry in history (`navigate(..., { replace: true })`, collapsing onto the board entry before it when they match). One header Back then skips the screen the user closed and does not reopen a fresh session.
- The header Repo button shows an accent dot while the shell still runs and the Repo screen is not open. The aria-label and tooltip detail say so too. The dot is read on project change, screen change, window focus and shell death, through `isProjectTerminalRunning` (one `has-session`, no pane or `ps` probe), and only while the button renders. It is not polled, because only opening Repo starts a session.

## Alternatives considered
- Kill the shell on Back to Board. Rejected: keeping a long build or a server running while you look at the board is the reason Repo is a tmux session.
- An indicator per project in the sidebar or dashboard. Rejected for now: it needs a per-project poll, and the tmux Sessions menu already lists every running Repo shell.
- Polling the state for the dot. Rejected: a second client can open Repo, but window focus covers that case at no cost.
