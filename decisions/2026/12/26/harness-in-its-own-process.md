# The harness runs in a process of its own

On in Canary builds since 2026-12-26 and, by the user's decision of 2026-12-27, in stable ones on every platform. Off in
a source checkout. `DEV3_HARNESS_PROCESS=0` turns it off, `1` on.

Behind that decision: a day of real use on one Mac (10 starts, 8 in-app updates, no crash, 1082 of 1082 turns ended, all
26 paused chats went on), and `scripts/verify-packaged-harness.ts` on bundles of all five release platforms. Its real
memory is `footprintMb` in the `harness-memory` log lines; RSS counts freed pages and read three times as much.

## Context

Every dev3 Agent worker was a thread of the app. A native crash in one thread, or the memory of one, ended the app with
every window, terminal and chat. No chat may do that.

## Investigation

Bun 1.4.5: a segfault, an abort or a kill for memory in one `Worker` ends the whole process; in a child process it does
not. A child with IPC can be started from a worker thread, also by the compiled `dev3 remote` binary (`BUN_BE_BUN=1`).
`Atomics.waitAsync` never woke up in a Bun worker, so a shared number cannot be awaited.

## Decision

- One child (`workers/harness-process.ts`) hosts the worker threads. It only passes messages on; `harness-worker.ts` is unchanged.
- The pipe belongs to a link thread in dev3 (`workers/harness-link-worker.ts`, `harness/process-relay.ts`), not to the main thread, which never decodes it.
- `harness-thread.ts` is the seam: `account-worker.ts` gets a node `Worker` or a thread in the child with the same three calls. A crash ends every thread with a reason, and what a dead worker meant before holds.
- Commands stay in dev3's command thread, and so does the list of background commands: they live through a crash of the
  child. A call's output goes command thread → link → child; the bytes read come back, so a slow reader still holds the command back.
- Memory cannot be shared across processes. The two numbers a turn reads without asking (`ended`, `approvals`) go through `shared-flag.ts`, which tells the child each change. A blocked thread still sees them: the child's main thread writes them.
- It starts with the first worker, ends after a minute with none, and starts again with the next one after a crash. When it
  ends twice before it ran anything, dev3 hosts the workers itself until it restarts.
- When dev3 goes, by quit, crash, kill or update, the pipe closes and the child kills itself. An old child never outlives its dev3, so it never meets a new one.
- A crash cannot be pinned on a chat: Bun's crash report names no thread. So for ten minutes after one, each new worker gets a process (and link) of its own, which ends with it. The chats go on there, and one that crashes again ends only its own worker, at most four chats, not everybody's one automatic try. An idle process costs about 12 MB.
- Silent for a minute (twelve pings), it is killed, as a worker is.
- For CPU and memory figures the child is dev3's engine; what it starts is the task's (`process-owners.ts`).

## Risks

- One crash ends every running chat, not only the one that caused it. They go on by themselves, once (`resume-after-a-harness-crash.md`).
- A change of permission mode reaches a turn a message later, about a millisecond, not at once.
- `ps e` shows the child the app's own environment, as it shows the app's. Account keys travel over the pipe, never as arguments.

## Alternatives considered

- One process per account or chat: a crash would cost less, but each pays the memory of a runtime and of pi.
- Node's or Bun's IPC on the main thread: decoding large messages there is the stall this removes.
- Commands in the child: a crash would end every server and long build the agents started.
