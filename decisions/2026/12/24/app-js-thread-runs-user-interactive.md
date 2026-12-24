# The app's JavaScript thread runs at user-interactive priority on macOS

## Context
One thread of the desktop app serves every click, keystroke, terminal byte and CLI call. It ran at the default priority (31), the same as every test and build the agents start. On a Mac with several times more runnable threads than cores, macOS then lowers the priority of a thread that keeps using CPU, and the app stalls although it has little to do.

This is separate from App Nap (`app-nap-off-while-the-app-runs.md`), which froze the process for up to 94 seconds. App Nap must stay fully off for this priority to hold: a partial nap caps the thread at 28.

## Investigation
Measured in the built app with a throwaway `DEV3_HOME`, on a 16-core Mac at a load average of 45-75 from real work. The same process switched its thread between the two priorities every 5 seconds, so both saw the same load. A main-thread job of about 95 ms of CPU ran repeatedly; a client typed into a terminal and called an RPC.

| Heavy main-thread work | Default | User-interactive |
|---|---|---|
| Thread priority seen | 12-31 | 37 |
| Job of ~95 ms CPU, p95 / max wall | 882 / 1022 ms | 94 / 96 ms |
| Terminal echo, p95 / max | 1109 / 1451 ms | 121 / 190 ms |
| `getProjects`, p95 / max | 663 / 884 ms | 94 / 191 ms |
| Stalls over 500 ms | 18 in 89 s | 0 in 83 s |

With light work (19 ms jobs) echo and RPC were about equal. Frame times of the UI in a headless Chromium were equal in both modes: p99 10-11 ms, no frame over 50 ms.

Processes, their children and Workers started from the raised thread stay at 31, so agents gain nothing.

## Decision
`raiseAppThread()` in `src/bun/thread-scheduling.ts` calls `pthread_set_qos_class_self_np(QOS_CLASS_USER_INTERACTIVE)` from the desktop entry, once a relaunch can no longer hand off. A failure is logged and startup goes on. The same module reads the thread's CPU time, its priority and the process footprint, which the event-loop stall log now reports with a cause.

## Risks
Heavy work on this thread now wins over other programs, but it is one thread, so at most one core. It does not make a long synchronous job shorter than its CPU time: such work still belongs in a Worker. `dev3 remote` (headless) is unchanged.

## Alternatives considered
- `nice` / `setpriority`: no measurable effect under load (p50 of a 100 ms job stayed near 1.5 s), and raising needs root.
- Lower the agents with `taskpolicy -c utility`: every descendant inherits it, and the same job took 3 times longer than at default priority. A change to how fast agents work is a separate decision.
