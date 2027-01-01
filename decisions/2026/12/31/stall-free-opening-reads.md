# Ask the disk off the event loop, and macOS without a child

## Context

On a busy Mac a tip read held the loop for 2.1 seconds, all samples in `Bun.file().exists()` despite the `await`. Starting `ioreg` took 985 ms before there was a child to wait for. Board identity checks also blocked, and Bobr workers repeatedly resolved the same history of file reads.

## Decision

Read tip JSON directly with `node:fs/promises`. Await file identity checks under the same locks, including after cloning and before and after rename; never share a pending stat with another reader. On macOS query CoreGraphics for seconds since any HID input, caching only the function.

In Bobr prepare physical paths in bounded batches after branching, for cleanup, restore and the initial manifest. Drop the snapshot on the first listing or tool call. It is only for matching historical reads, never for authorizing a skill or reading its contents.

## Risks

A cold board check can hold its lock for another event loop turn. Resolving read paths before a prompt can delay that prompt, but other conversations can run between batches. Later tool calls still resolve paths on demand.

## Alternatives considered

Caching idle time could miss a keystroke, and a timed board cache could overwrite another process's edit. A worker-wide path cache could hide a moved project or retargeted symlink.
