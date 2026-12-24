# Agents cannot stop other tasks by name, and a mass death has one way back

## Context

On 2026-12-24 an agent ran `pkill -f "sleep 900" -P 1`. macOS `pkill` stops reading options at the
first pattern, so `-P` and `1` became patterns too. About 17 agents in two projects, their tmux
sessions and the model proxy got SIGTERM within a second. dev3 survived, but every task had to be
resumed by hand, three were left with an empty shell that `dev3 agent resume` called running, and the
proxy stayed down until someone started it.

## Decision

- **Rule.** Every protocol body, lean and harness included, says to stop only processes you started,
  by pid. It fits by cutting prose; no text cap was raised.
- **Guard.** `~/.dev3.0/agent-bin` holds a `pkill` and a `killall` (`src/bun/agent-kill-guard.ts`),
  first on PATH for agent launches only. The script previews the targets with `pgrep` (or
  `killall -s`), finds whose each one is (`DEV3_TASK_ID` of the process or an ancestor, the agent's own
  tree, or a working directory in the worktree) and runs the real tool only when all belong to the
  task. Otherwise it lists what it would have hit and exits 126.
- **A broken guard.** The script needs neither dev3 nor its CLI. A missing or non-executable file leaves
  the next `pkill` on PATH. A check that fails inside the script refuses and names what failed, because
  running an unchecked `pkill` is the incident itself; `kill <pid>`, which nothing wraps, still works.
- **Login zsh.** macOS `path_helper` moves `/usr/bin` ahead of an inherited PATH, so dev3's
  `.zprofile` puts the directory back in front inside a task.
- **One notice.** The exit probe feeds `src/bun/agent-loss.ts`. Three agents seen alive and then dead
  within three minutes, exit code 0 excluded, make one banner with the likely cause and `Resume all`.
  A reported crash triggers a probe after 5 seconds instead of waiting for the 60-second tick.
- **Resume all.** The click is the consent for all of them. It uses the restore queue of the tmux
  restart. An agent whose card said it was working gets one note: check the state, then continue.
- **Idle shell counts as dead.** `refuseLive` replaces a terminal when every pane holds only an idle
  shell. A pane that runs anything keeps the refusal.
- **Proxy.** A proxy that exits by itself is started again on the same port with the backoff that
  failed starts already had. The attempt count resets after a minute of life.

## Risks

- The guard is a safety net, not a sandbox. An absolute `/usr/bin/pkill`, `kill $(pgrep ...)`,
  `ps | grep | xargs kill` and a login `bash` on macOS go past it. Only the rule covers those.
- Windows has no guard. The rule names `taskkill /IM`.
- An agent gets the guard at its next launch, not while it is running.
- The loss is remembered in memory only: restarting dev3 drops the notice.
- Whether an agent was working comes from the last probe that saw it alive, up to a minute earlier.
  The note therefore says that it answers nothing for an agent that was waiting for the user.

## Alternatives considered

- **A `dev3` subcommand behind the wrapper.** Rejected: installs of different versions share
  `~/.dev3.0/bin/dev3`, and an older one would break `pkill` for every agent.
- **A pre-command hook.** Rejected: only some agents have one, it costs a process per command, and it
  sees command text rather than the arguments a script really passes.
- **The wrapper in `~/.dev3.0/bin`.** Rejected: that directory is on the user's own PATH too.
- **A modal or a toast.** Rejected: a modal steals the keyboard, a toast is gone when the user is away.
