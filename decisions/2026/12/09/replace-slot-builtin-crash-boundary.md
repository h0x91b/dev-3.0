# A crashing built-in stops at its replace slot

## Context
Pre-release QA of the Cordis migration (v1.65.2): if `ActiveTasksSidebarBody` throws, the whole window shows
"Something went wrong". `sidebar-slot.md` and `destination-body-slots.md` accepted that a throwing built-in
"re-throws to the parent boundary", but the nearest parent boundary is the app root.

## Investigation
`<SlotHost>` catches the active item and renders the built-in fallback under a notice. The built-in is its own
fallback, so it throws again from the boundary's fallback branch, which nothing catches. `<SlotHost>` has three
callers, and all three escaped the same way: `sidebar`, `destinationBodies` and `boardViews` (built-in Kanban).
`terminalCompanion` does not use it: its built-in wraps the explorer in its own boundary inside the column
(`FileExplorerFrame`), so only the frame chrome around that boundary could still escape.

## Decision
`SlotHost` (`src/mainview/plugins/SlotHost.tsx`) wraps its crash branch (notice + fallback) in a second
`SlotErrorBoundary`. If the fallback throws too, that boundary renders one notice, the new required
`builtinCrashedMessage` prop, and nothing else. Each caller passes its own line: `sidebar.builtinCrashed`,
`destinationBody.builtinCrashed`, `boardView.builtinCrashed`. Everything outside the slot (task header, terminal,
navigation, the board's filter row) stays mounted. The same `resetKey` resets both boundaries.

## Risks
- The notice stays until the slot's reset key changes (another item is picked) or the host remounts. A built-in
  that throws on every render has nothing better to show anyway.
- Both boundaries log the error, so one crash prints two `[slots]` console lines.

## Alternatives considered
- A boundary around the sidebar column in `ProjectView` only: it fixes one of three identical escapes, and the
  slot-level fix is the same few lines.
- Detecting "active is the built-in" and skipping the first notice: `SlotHost` gets the fallback as a node, not
  a component, so it cannot compare them without a new prop. The nested boundary needs none.
