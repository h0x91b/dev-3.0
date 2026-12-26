# Memory that stays after a burst: what was ruled out, and two log fields that decide the rest

## Context

On 26 December the installed app (Bun 1.4.5) went from 777 to 1,736 MB between 05:00:53 and 05:05:53 and kept it for hours with no turn running; 470 to 784 MB at 01:15-01:20 was a smaller step. The JS heaps stayed flat. The memory is in Bun's allocator, mimalloc: macOS lists it as tag 240, "app-specific tag 1".

## Investigation

Each suspect ran alone in its own process on Bun 1.4.5 with a temporary HOME, and most of them again in the packaged app's shape: dev3 in a Worker, the main thread parked in native code. All returned to a plateau within 5 s, without a forced collection: 32 MB board rewrites, large command outputs, git reads, workers that parse 80 MB, CLI replies of 31 MB, heads of 1,500 Codex rollouts, a 77 MB chat with 23 worker restarts, and six real task launches with worktree, clone of `node_modules` and setup (165 MB before, 144 MB after).

Two things do hold memory:

- **A spawn with a `terminal` makes Bun `fork` on macOS.** While several threads allocate, about 37 of them left a footprint of 114-562 MB, memory that was free in the allocator and never given back, against 31-37 MB without them or with ordinary spawns. Bun 1.5.0 left 94 and 138 MB. One such spawn leaves 2-8 MB, and the app made six in that night, so this does not explain the step.
- **A window that stops reading its socket** makes Bun buffer everything sent to it, up to Electrobun's 1 GB limit. It drains and frees when the window reads again. The app's socket had an empty send queue while it held 1,875 MB, so this was not it either.

The cause of the step is not known.

## Decision

`[app-memory]` gains `allocatorLiveMb`, from `heapStats().mimalloc`, and a `jump` line within ten seconds of a growth of 100 MB. The first tells memory still in use from memory freed and not given back; the second narrows five minutes to ten seconds.

## Traps

- `footprintMb` under-counts: mimalloc reuses a page it gave back without telling macOS (`MADV_FREE_REUSE` is skipped on purpose). A process with 92 MB of live data showed 24 MB. So `otherMb` can be negative, and a jump may be late to appear.
- `memoryUsage().current` of `bun:jsc` is the footprint, not the bytes in use.
- The `bun` in a shell may be 1.3.14; measure with the app's own binary, `Contents/MacOS/bun`.

## Alternatives considered

- **Bun 1.5.0**: a new allocator, one week old, and it only reduces the fork residue. Not without the usual checks of a Bun bump, and not for a cause we have not named.
- **A forced collection after a worker ends**: `Bun.gc(true)` returned none of the residue on the bench.
- **Starting terminals from a small helper process**, so that the fork copies a small process: would remove the fork residue (114-562 MB after about 37 spawns under load, 2-8 MB for one). A medium change in the terminal code, and not the cause of this step. Take it up if `jump` lines follow terminal spawns.
- **A cap on what waits for a window that does not read**: 20 replies of 30 MB left 781 MB waiting on the bench, and Electrobun allows 1 GB. It needs a resync after a drop. Take it up if a jump shows `allocatorLiveMb` as high as the footprint while the window is hidden.
