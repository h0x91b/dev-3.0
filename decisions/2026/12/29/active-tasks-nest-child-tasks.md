# Active Tasks nests child tasks inside the readiness tiers

## Context
The sidebar groups by readiness (`decisions/2026/07/11/sidebar-readiness-tiers.md`), so a coordinator's children were scattered among unrelated tasks. The board's Tree view shows lineage but not beside an open task.

## Decision
`nestTiers` (`src/mainview/components/sidebarNesting.ts`) post-processes the tiers of `groupTasksIntoTiers`; the tier rules stay untouched. A family takes the tier and position of its most urgent member, so a child that needs the user lifts its waiting parent instead of being buried under it. A tier's count is only the tasks that belong to it themselves, so NEEDS YOU keeps its number when nesting is switched on. For that, NEEDS YOU outranks the headerless coordinators tier: a coordinator with a task below it that needs the user moves into NEEDS YOU with its family, and goes back when nothing there does. A child whose parent is not listed (finished, hidden, filtered) goes under the nearest listed ancestor, through `TaskLineage.parentIdByChild`. A typed search ignores collapsed parents, and a parent stays unfolded while it holds the open task or the task whose completion dialog is on screen.

The option is off by default and sits in a View menu (`SidebarViewMenu.tsx`) in the filter row, together with "Show hidden tasks", which replaces the standalone eye. The eye's red dot moves to the View button. The option and the collapsed parents live in `localStorage`, like the sidebar's scope.

## Risks
A waiting parent can stand under NEEDS YOU and move when a child's status changes. With nesting on, a coordinator no longer has one fixed place. WAITING disappears when all its tasks belong to families that need the user. Revealing hidden tasks now takes two clicks instead of one.

## Alternatives considered
- One more icon beside the eye: a third glyph in a 240px row that says nothing about what it does.
- Placing a family by its root: buries a question under a waiting parent, against the point of the tiers.
- Keeping a coordinator's family in the coordinators tier: that tier has no header or count, so the family's questions vanish from NEEDS YOU.
- Listing such a child in NEEDS YOU outside its family: keeps the count but breaks the nesting for the most common parent.
- Reusing the board's `buildTaskTree`: it folds variants into one node and orders by newest, while the sidebar shows each variant and orders by urgency.
- Always on: changes the list for everyone who reads it as a flat queue.
