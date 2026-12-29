# A dev server stop reads the listeners before the live servers

## Context

Stopping one dev server also reaps processes that detached from it: anything that listens on one of the task's pool ports, works in its worktree and belongs to no known server. `dev3 dev-server stop api`, run 0.3 s after `start web`, killed `web` this way.

## Investigation

Reproduced with real processes on the tmux, native and headless hosts. Two separate windows made a live sibling look detached:

- The process tree came from the shared `ps` cache, up to 5 s old. The sibling's pane was known, but the server process it had just spawned was not in the tree.
- The live servers were listed before the listening ports were scanned. A sibling that came up in between held a port and was in no list.

## Decision

`killDevServerSession` (`src/bun/rpc-handlers/tmux-pty/dev-servers.ts`) scans the listeners first, then takes a fresh `ps`, then lists the live servers. Whatever held a port in the first read therefore already has its server and its parents in the later ones. tmux creates session and process together, a native split publishes its pane under the lock the reader takes, and a headless run is recorded in the same tick as its spawn. When `ps` returns nothing, no port holder is reaped, because every child would look detached.

## Risks

An orphan that binds its port after the first scan is missed by this stop; it is logged as a port still held, and the next stop reaps it. A stop that has no start snapshot can wait up to 3 s for a port its starting sibling keeps.

## Alternatives considered

- **Look again right before the kill.** A second pass over the same data. The right order needs one.
- **A lock per task around start and stop.** It ends when the start returns, before the server has spawned its children, and does not cover a second app instance or the stale `ps`.
