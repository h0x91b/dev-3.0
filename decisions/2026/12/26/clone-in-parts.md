# `node_modules` is cloned in parts, and polls read files off the main thread

## Context
On 26 December the user's app stalled 94 times between 15:35 and 18:15. 35 of the stalls were the rate-limit poll's own file reads. Two, up to 1.9 s, were a `harness event`; earlier that day eleven more, up to 3 s, had no name.

## Investigation
- **One `clonefile(2)` of a tree is one APFS transaction, and every `rename(2)` on the volume waits for it.** The saved stacks of the two `harness event` stalls end in `rename`, and thirteen of the day's stalls in `waiting` fell inside a worktree clone. On this repo's `node_modules` (129,000 entries) the worst write-and-rename beside the clone took 3.6 s and 2.6 s; in parts, 39 and 49 ms. Moving the call to a worker (`decisions/2026/10/01/clonefile-off-the-host-thread.md`) kept the JavaScript free, not the disk.
- **The poll is cheap until macOS drops the files from its vnode cache**, which was full (263,168 of 263,168). The same poll then waits for the disk 2,400 times.
- **`Bun.file(x).text()` decodes on the calling thread, and bytes that are not UTF-8 take a slow path of about 140 MB/s.** It has no JavaScript frame, so no crumb sees it. Stacks of `busy` stalls match it address by address. `git.ts` did that to every untracked file of a worktree up to 1 MB, screenshots included: 60 of them in parallel held the thread for 267 ms, `readFile` 11 ms.

## Decision
- `clone-tree.ts` clones what holds at most 1,000 entries in one call and makes the folders above that itself, in a draft that is renamed into place when complete. Drafts live in `.dev3-clone-drafts` of the worktree, with a `.gitignore` of their own: an untracked draft would pass for the user's work after a kill and keep the failed worktree. They go with the worktree, or when it is prepared again.
- `changed-files.ts` reads what a poll needs through `fs/promises`, four at a time, and keeps what it parsed until the file changes. `rate-limit-monitor.ts` uses nothing else.
- Untracked files are read as bytes and decoded only when they are text.
- The stall line has `watcherLateMs`: how late the stall watch, a thread as urgent as the main one, woke in the same moment. Near the stall's length: the machine gave nobody a core. Near 0: the main thread waited for a call of its own.

## Risks
- A clone is no longer one snapshot: a package installed into the source meanwhile can arrive in part. A file that vanishes makes the clone fall back to `cp`, as before.
- A clone took 0 to 2 s longer on a busy machine.
- A process start (`posix_spawn`) still blocks, 1.2 s once, while macOS checks the program's signature.

## Alternatives considered
- **A worker for the poll**: 10-20 MB and a thread for work that waits for the disk anyway.
- **Making every rename asynchronous**: some 60 places, and each write that must be on disk before the next step would need a new order.

## Addendum, 2026-12-26: the conversation archive of a finished task
On 24 December 25 of 73 cleanups were followed by a stall of up to 0.9 s, on 25 December 12 of 39. On 26 December 45 of 47 finished tasks had nothing to archive and 11 stalled all the same: the time goes into opening every Codex session on the machine (1,046) to find the ones of this worktree, once per task. The handoff worker does it now, one task at a time. When many tasks end at once the longest part is still removing their worktrees, 10 s at the median, and that runs in other processes. The worktree is removed only after its archive. A close that a quit interrupted archives when the next start resumes it (it did not before), and an archive that failed waits in `~/.dev3.0/pending-archives` for up to five starts.
