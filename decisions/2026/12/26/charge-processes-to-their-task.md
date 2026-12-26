# Charge every process to its task, never to the app

## Context
The CPU popover said "The app itself 1032%" while dev3's main process used 11% of a core. The figure was the sum of the whole tree under dev3's pid. A terminal task lives under the tmux server, but the commands of a dev3 Agent task are children of dev3's own process, so every render and test run of every chat was charged to the app. The memory popover had the same fault.

## Investigation
Measured on macOS with 1,130 live processes:

- The dev3 Agent engine is not a process. Its workers are threads of the main process, named `dev3-harness`; the OS counts CPU time per named thread (`proc_pidinfo`, `/proc/self/task`).
- `DEV3_TASK_ID` is in the environment of every command dev3 starts for a task, and survives a detach and a reparent. macOS hides the environment of its own binaries (`/bin/bash`, `/usr/bin/perl`), so it cannot be the only sign.
- WebKit's XPC services are children of launchd with none of our environment. macOS names the app responsible for each, and that is dev3's launcher both for our window and for a task's Playwright. The path tells them apart: ours is the system copy.
- The tmux server keeps the environment of whichever task started it first, so it must be named before its environment is read.
- Cost beyond the `ps` that already ran (about 65 ms): 8 ms at the median, 20 ms at p95. No extra spawn.

## Decision
`src/bun/process-owners.ts` is the only place that decides whose a process is: `app`, a task, `unknown` (started from dev3, no known task) or `outside`. CPU, memory, task cards, the Sessions popover and `dev3 stats memory` all sum its answers. In order:

1. dev3's own pid, launcher and terminal servers; task terminal shells; children dev3 noted when it started them (`started-processes.ts`).
2. The task id in the process's own environment, if the board knows that task.
3. The parent's owner. A child of dev3 itself that nobody noted is `unknown`, unless it runs inside a task's folder.
4. For an orphan: its owner in the last sample, its process group, the app it ships beside, the app macOS holds responsible, its working folder.

In doubt the answer is `unknown`, which has its own line. The engine's share is its threads' part of the main process's CPU, and its memory the workers' JS heaps. Where threads cannot be told apart the app's line says it includes the engine.

CPU inside the machine is shown in cores everywhere ("10.3 cores", "15.8 of 16 cores busy"). The header pill keeps the share of the whole machine, which is what the user's warning levels are set in.

## Risks
- The macOS calls are private or undocumented in part. Without them attribution falls back to the process tree and the notes, and more lands on `unknown`.
- dev3 started from a terminal is not what macOS holds responsible for its window, so the window then counts as outside dev3. The packaged app is not affected.
- A daemon shared by several tasks (a Gradle or adb server) is charged to the task that started it.
- `ps` CPU is a recent average, so the lines need not add up to the busy cores exactly.

## Alternatives considered
- Subtract known tasks from the app's tree: whatever is missed still lands on the app.
- `lsof` for working folders in the poller: seconds on a loaded machine (`decisions/2026/10/26/bound-lsof-scans.md`).
- Percent of the whole machine for every row: adds up with the pill, but most rows would read 0% or 1%.
