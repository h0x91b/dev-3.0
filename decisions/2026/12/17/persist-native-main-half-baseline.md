# The native main-half baseline lives in the coordinator record

## Context

`decisions/2026/12/15/main-agent-keeps-left-half.md` remembered the layout dev3 last cut (or a `manual` / `pending` marker) in an in-process map per task. After an app restart a native window with several panes had no baseline and counted as manual, so nothing re-cut it until only the main pane was left.

## Decision

The coordinator record is the only source of truth for the main-half baseline. When publishing a change, the coordinator combines its in-memory tree with the baseline read under the file lock unless the change supplies a new baseline. In memory, `NativeMultipaneRecord.mainHalf` holds a decoded `NativeMainHalfBaseline`. Only `record.ts` converts it to and from the optional on-disk field in `coordinator.json` with kinds `applied` (serialized layout, grid and reported size), `manual` or `pending`. The schema version stays the same and missing, malformed or unknown values read as absent.

`nativeTaskPaneWindow` recovers the tree, live panes and baseline together. A zero dimension means the pane size is unknown. The planner uses the last applied grid or the default terminal size and stores a null reported size. A user split or geometry change writes the manual marker atomically with the new tree. Automatic geometry and baseline writes respect a manual marker under the same lock, and a reset clears only a marker on a lone main pane. A new epoch starts without a baseline and teardown removes the record.

## Risks

An older build that rewrites the record drops the field, so the window counts as manual until only the main pane is left; a newer build reading an older record sees no baseline, which is the same state as before this change. Each applied cut writes the serialized tree into the record, a few hundred bytes.

## Alternatives considered

A sibling file in the coordinator directory: an older build would leave an orphan, the directory could not be pruned and would show up in `listCoordinatorIds`, and the file would need its own epoch guard. A schema version bump: builds up to N-2 would stop reading the record and lose the whole pane set.
