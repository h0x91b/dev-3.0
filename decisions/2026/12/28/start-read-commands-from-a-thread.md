# Read-only commands start from a thread

On a busy Mac the kernel held `posix_spawn` itself for up to 2.5 s (19 stalls, 19.8 s in 5.3 h of work). On the main
thread that is a frozen window. In a test that held the call for 1.5 s, the main thread paused for 1512 ms with a direct
start, 22 ms with the start in a Bun worker, and 16 ms with the start in a helper process.

## Decision
- `spawn-thread.ts` keeps two workers. A command goes to one that is not waiting for a start, so a held start delays
  nothing else. On in Canary and dev builds; `DEV3_SPAWN_THREAD=1` or `0` says otherwise. Never on Windows (not measured).
- Only commands that change nothing: `ps`, `sysctl`, `vm_stat`, `lsof`, tmux list/show/print commands, and
  `git status | rev-parse | rev-list | merge-base`. `git symbolic-ref` stays out: with a second argument it moves HEAD.
- The order is worked out on the main thread as for a direct start: same argv (`--no-optional-locks` included), folder,
  environment and QA stand-ins. The caller waits inside the same lock as before.
- **A command that was handed over never starts twice.** If its thread dies, git and tmux report "could not ask", as at a
  timeout. Only what no thread had yet starts directly, and so does everything after the first dead thread.
- A start held for 250 ms or more leaves the log line `A held start did not hold the main thread`.

## Alternatives considered
- A helper process: no better for the window, 136 MB more, and its children could outlive the app.
- Writes too: later, after some days of stall numbers from Canary.
