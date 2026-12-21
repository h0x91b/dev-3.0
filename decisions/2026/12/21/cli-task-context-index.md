# Resolve CLI context from an ordered task index

## Context

The CLI needs a full task ID even when the app is offline. Worktree prefixes can collide, and hidden harness tasks must stay invisible.

## Investigation

On a 27 MiB board, a single context lookup took 36–42 ms. Dispatch and socket discovery both looked up the same task, and `current` looked it up a third time.

## Decision

In `src/bun/data.ts`, `rawSaveTasks` writes an optional sibling `task-context.json` under the board lock after saving the unchanged board format. It preserves file order, IDs, sequence numbers and agent IDs so the CLI can apply today's visibility setting. In `src/shared/project-task-files.ts`, `CliTaskReader` caches each board by file identity for one invocation, sharing the same full parse across fallback and offline reads.

## Risks

Every save adds one small atomic write. An older writer, a copied board or an interrupted save can leave the index stale, so `src/shared/task-context-index.ts` checks device, inode, size and nanosecond modification and change times. Missing, stale or malformed indexes fall back to the board until the next save. No existing file needs migration or retirement.

## Alternatives considered

Memoization alone still pays for the entire board on every hook. Trusting a path prefix or environment ID loses visibility and collision checks, while socket resolution adds a round trip and requires a separate offline path.
