# A watchdog thread saves the main thread's stack during a stall

## Context
On 24 December the app's JavaScript thread stalled 102 times in 114 minutes, up to 11.5 s, and 93 of the stalls were `waiting`: the thread used almost no CPU. `loop-monitor.ts` runs on that thread, so it speaks only after the stall and cannot say what the thread waited for.

## Investigation
**`sample` can read the signed, hardened app, with SIP on and no entitlement or grant of ours.** Apple gives `/usr/bin/sample` `com.apple.system-task-ports.read`. Checked on macOS 26.6.2 with a copy of the release's `bun` that sampled itself from a worker while its main thread was blocked: 6 of 6 from a shell inside dev3, 3 of 3 as a launchd job, 3 of 3 as an app started by LaunchServices. All 12 host samples the opt-in freeze collector took in the installed app in October hold full stacks too.

**A trap for the next person:** the same probe failed every time when the app bundle's executable was a shell script. LaunchServices starts such a script under Rosetta, `sample` is a universal binary and inherits x86_64, and it then cannot read arm64 threads (`failed to get thread state`). It still exits 0 with an empty call graph. Use a Mach-O launcher, as dev3 does.

**Cost**, same signed binary, three pairs of 40 s runs side by side at load about 100: 0.71 ms of CPU per second with the loop monitor alone, 1.25-1.43 with the watchdog, so about 0.06 % of one core and 6 MB of memory. A blocking breadcrumb costs 0.13-0.23 µs, a job 1.2-2.9 µs. While `sample` runs, a thread that computes got about 12 % less done (one noisy run at load 130); a thread that waits loses nothing.

**Starting a process blocks the caller.** At load 89 a spawn call took 1.3-1.6 ms at the median and up to 103 ms, so a burst of them can add up. That is why spawn calls are breadcrumbs and not only `spawnSync`.

## Decision
- `stall-breadcrumbs.ts` keeps what ran since the last tick of the loop monitor. The stall line reports `blocking` (held the thread) and `inFlight` (open beside it) apart, because only the first is evidence of a cause. Names are constants; programs and git verbs come from allow-lists.
- `stall-watch.ts` starts one worker on macOS. The loop monitor's existing tick bumps a shared counter; the worker reads it every 250 ms and runs `sample <own pid> 1` after 750 ms of silence. One stack per stall, two minutes apart; 15 s after one that came too late.
- The worker runs at user-interactive priority like the thread it watches, or a busy Mac would wake it after the stall. When its own check comes late, the Mac slept or gave nobody a core, and it counts the silence afresh.
- Files are `0600` in `logs/stalls`, the newest 30, 1 MiB each, the app's thread first so the cap cuts the others. An empty call graph is not saved. Nothing is sent anywhere.

## Risks
Bun is stripped: its own frames and JavaScript are `???`. The stack gives the system call or lock, the breadcrumbs give the work. Stalls shorter than about a second end before `sample` attaches. If a later macOS takes the entitlement from `sample`, the log says `No stack for this event loop stall` and the breadcrumbs remain.

## Alternatives considered
- **`thread_suspend` and walking the stack from the worker**: can deadlock the app when the stopped thread holds the allocator lock.
- **Extending the freeze collector** (`decisions/2026/09/16/observe-freezes-outside-the-host-loop.md`): it is opt-in because it also records terminal output and inspects WebKit processes, waits 5 s and takes three samples per run. Most stalls here are 0.5-5 s.
- **Always-on profiling of the thread**: a cost in a healthy app. Superseded: at 20 ms it costs too little to measure, see `decisions/2026/12/27/functions-named-in-a-stall.md`.

## Addendum, 2026-12-26: requests, pushes and dev3 Agent work get names, from 200 ms on
On 26 December 43 stalls were `busy` and nearly none had a `blocking` crumb. 36 of them overlapped a board change or a full `getTasks` answer. On a synthetic 31 MB board neither took over 60 ms, not even with a 2 GB heap, so the overlap is a lead and no cause. The log now starts at 200 ms and names each request up to its first `await`, each push, each board listener, and the harness's messages and file reads. `answered` lists requests that finished around the stall, because Electrobun packs and encrypts an answer after our handler returned.
