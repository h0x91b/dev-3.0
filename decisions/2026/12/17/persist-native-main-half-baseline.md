# The native main-half baseline lives in the coordinator record

## Context

`decisions/2026/12/15/main-agent-keeps-left-half.md` remembered the layout dev3 last cut (or a `manual` / `pending` marker) in an in-process map per task. After an app restart a native window with several panes had no baseline and counted as manual, so nothing re-cut it until only the main pane was left.

## Decision

The baseline is an optional `mainHalf` field of the pane set's `coordinator.json` record (`NativeMultipaneRecord`): `{ kind: "applied", layout, grid, reported }`, `{ kind: "manual" }` or `{ kind: "pending" }`, the tree serialized with `serializeSplitTree`. The schema version is not bumped. A missing, malformed or unknown value parses as absent and never makes the record unreadable. Every record write of the coordinator (split, close, geometry publish, focus, reconcile in `recoverPaneSet`) carries the field from the record read under the lock, so a write by another process is not overwritten from a stale copy; a new coordinator epoch writes none, and teardown removes the record with it. `publishGeometry(tree, { mainHalf })` writes the tree and the baseline in one atomic write, `setMainHalf` writes only the field under the same lock and epoch check, and `src/bun/main-half-layout.ts` reads the tree and the baseline together (`nativeTaskPaneWindow`). The in-memory map is deleted, so the disk is the only source of truth.

## Risks

An older build that rewrites the record drops the field, so the window counts as manual until only the main pane is left; a newer build reading an older record sees no baseline, which is the same state as before this change. Each applied cut writes the serialized tree into the record, a few hundred bytes.

## Alternatives considered

A sibling file in the coordinator directory: an older build would leave an orphan, the directory could not be pruned and would show up in `listCoordinatorIds`, and the file would need its own epoch guard. A schema version bump: builds up to N-2 would stop reading the record and lose the whole pane set.
