# Attention badges persist in the renderer's localStorage

## Context

The red task-card badge lived only in renderer memory (`bellCounts` / `bellReasons` / `questionBells` in `src/mainview/state.ts`), so a restart, update or reload lost every unread badge.

## Decision

`useAppState` restores the three maps from the `dev3-attention-badges` key in a lazy `useReducer` initializer and writes them back when they change (`src/mainview/attention-badge-storage.ts`). Clearing and focus rules are unchanged. Because a task can change while the app is closed, `App` reconciles the restored badges once at startup against `getAllProjectTasks` (`reconcileRestoredBells`): a task no longer active loses its badge (a To Do task too, as a restart dropped it before), and one out of User questions loses its questions share. `removeTask` keeps the badge, because it also fires for a cross-project move and for tasks hidden by the harness visibility switch (`src/bun/harness-visibility-switch.ts`). Completion offer bells are tracked apart (`offerBells`) and never stored; the backend replays pending offers on connect and raises them again.

## Risks

Storage is per browser and per origin: the desktop app and a remote browser remember separately, and a remote address that changes starts empty. Windows or tabs sharing one storage overwrite each other, last write wins. Attention still queued by Focus Mode in the backend at shutdown is lost. A `dev3 attention --clear` or a withdraw pushed while no renderer is connected (closed remote tab, app window not loaded) is lost too, so the restored badge and its stale reason stay until the task is opened. A badge of a deleted task stays in storage, unseen (a few bytes). An offer reason with the same text as a `dev3 attention` reason on the same task is stored without that reason (deferred). An agent completion request replayed before settings load still rings no bell (the same race exists on main; unlike the merge-offer replay it is not gated on settings), so after a reload its card may show no badge while its strip shows the offer.

## Alternatives considered

A backend file plus RPC: much bigger and needs cross-client sync of badge state, which does not exist today.
