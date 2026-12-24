# A silent dev3 Agent worker gets a minute, and its commands end with it

> Context superseded on 2026-12-24 by `decisions/2026/12/24/harness-worker-pool.md`: an account's chats no longer share one worker, only those of a full pool do.

## Context
All chats of one dev3 Agent account share one worker thread. On 2026-12-23 six chats died together: one of them blocked the thread for about 14 s, and the host ended the worker after two silent checks, 5 s apart. Nothing in the app log said so. The shell commands of the dead turns kept running, and the automatic retry could run the same command beside them. The chats that had not reached the model were retried three times into the same block, all at the same moments.

## Investigation
- Measured healthy blocks of that thread reach 20.7 s (a long chat's context on a machine with a load of about 250) and 14.4 s in ordinary use.
- The old limit was not a sharp 10 s: with checks every 5 s it fell anywhere between 10 and 15 s.
- `Worker.terminate()` in Bun 1.3.14 ends a JS loop in about 2 ms, but a thread inside a system call or `execSync` only once that call returns. Whoever waits for its `exit` event waits as long.
- Ending a worker does not end its child processes. Killing a child wakes the shell that waits for it, which then starts the next command of `a; b`.
- Stop was a message to the blocked thread, so on a silent worker it did nothing.

## Decision
- **Limits** (`DEFAULT_WORKER_POLICY` in `account-worker.ts`): checks stay at 5 s. From 10 s the chats say the agent is not responding; at 60 s the worker is ended. 60 s is three times the longest measured healthy block and half of the 120 s allowed while code loads, which stays.
- **Stop on a silent worker** ends that one chat from the host. The run is fenced first by a shared flag (`HarnessTurnRequest.ended`): awake again, the thread stores nothing in that session and starts no command for it. The other chats go on; the worker takes no new turn and is replaced.
- **Commands**: the worker tells the host of every process a turn starts (`worker-command-watch.ts`), and the host ends them before it settles the turn (`worker-commands.ts`): freeze the process group, list the tree, then kill on macOS and Linux; `taskkill /T /F` on Windows. A server whose tool call had already ended is left alone.
- **Synchronous commands** cannot be told of in time, so they get five sixths of the limit (50 s, or 100 s while code loads) and then fail with `ETIMEDOUT`.
- **Log**: every silence, recovery, kill and crash goes to the app log with a hashed account id, the live chats and the last step of each, and the machine's load.
- **Retries**: none after a second hang in a row of the same message before any model call; the chat says so and Retry stays. Every backoff gets a random part of up to its own length on top, never below the provider's `Retry-After`.

## Risks
A worker that hangs for good now holds its chats for a minute instead of ten seconds; Stop is the way out. `Bun.$` and a process that starts its own session (`setsid`) escape the watch, and so does what a compound synchronous command leaves behind. On a machine too busy to list its processes in 3 s only the process groups are ended. A subagent's card does not say that its worker is silent. The kill was measured with real workers on macOS only: the Windows path (`taskkill`) has unit tests alone, and Linux shares the macOS code.

## Alternatives considered
- One worker per chat: the real cure, a separate task.
- 30 s: only 1.5 times a block already measured. 120 s: leaves a truly hung chat unexplained for two minutes and removes the difference from the load window.
- Killing process groups found by scanning for the worker's children: they are the app's own children, mixed with every other terminal and server it started.
- Waiting for the worker's `exit` before the turns settle: a thread in a system call would keep its chats open for as long as it hangs.
