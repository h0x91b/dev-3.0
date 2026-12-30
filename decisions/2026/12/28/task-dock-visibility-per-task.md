# The task dock is hidden per task

Extended on 2026-12-29 by `decisions/2026/12/29/side-panel-tabs-on-both-sides.md`: Hide is per task and column, stored as `<task>:left`, `<task>:right`, `<task>:left-outer` and `<task>:right-outer`; a plain task id still means both.

## Context

Hide on the task dock (`src/mainview/task-panels/dock-store.ts`) was one app-wide flag, so hiding the panels in one task hid them in every task.

## Decision

- **One choice per task**, for dev3 Agent tasks and terminal tasks alike. All chats of a task and its terminal share it: a conversation key is reduced to its owner task id.
- **`dev3-task-dock-hidden` keeps its name and now holds a JSON array of hidden task ids**, newest last, capped like the other per-task memory. A task not in it shows the dock.
- **The old value `"1"` is ignored.** Read as a default, it would hide the dock in every new task with no way to change it.
- **Opening a panel reveals the dock of its own task only.**

## Risks

- Past 200 hidden tasks, the oldest one shows its panels again after a reload.
- A second window that is already open keeps its own view of the choices until it reloads.

## Alternatives considered

- **Keep the app-wide flag as a default under per-task choices:** nothing in the UI could change the default.
- **A choice per conversation:** switching chats of one task would move the panels.
- **A setting:** Hide and Show already are the control.
