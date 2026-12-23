# Attention badges persist in the renderer's localStorage

## Context

The red task-card badge lived only in renderer memory (`bellCounts` / `bellReasons` / `questionBells` in `src/mainview/state.ts`), so a restart, update or reload lost every unread badge.

## Decision

`useAppState` restores the three maps from the `dev3-attention-badges` key in a lazy `useReducer` initializer and writes them back when they change (`src/mainview/attention-badge-storage.ts`). Clearing and focus rules are unchanged. Because a task can change while the app is closed, `App` reconciles the restored badges once at startup against `getAllProjectTasks` (`reconcileRestoredBells`): a task no longer active loses its badge (a To Do task too, as a restart dropped it before), and one out of User questions loses its questions share. Only an entry still exactly as restored is touched, so a badge raised while the request was in flight stays. `removeTask` keeps the badge, because it also fires for a cross-project move and for tasks hidden by the harness visibility switch (`src/bun/harness-visibility-switch.ts`). Completion offer bells are tracked apart (`offerBells`) and never stored; the backend replays pending offers on connect and raises them again. Their reasons take no slot under the per-task reason cap, so they never evict a stored one. Windows sharing one storage merge per task on write: a window saves only the tasks it changed since its last save. A task another window removed stays removed unless this window got a new bell for it; a saved task is this window's whole entry, so its count can include bells already read elsewhere.

## Risks

Storage is per browser and per origin: the desktop app and a remote browser remember separately, and a remote address that changes starts empty. Deferred: a reasonless restored badge of an inactive task survives the startup reconcile if any badge changes while it waits, until the next start or until the task is opened. Deferred: two windows writing in the same instant can interleave read and write, since localStorage has no transaction. Windows' displayed badges can differ until a restart, and a bell one window suppressed because it was viewing the task can still be restored from another window's save. Attention still queued by Focus Mode in the backend at shutdown is lost. A `dev3 attention --clear` or a withdraw pushed while no renderer is connected (closed remote tab, app window not loaded) is lost too, so the restored badge and its stale reason stay until the task is opened. `getAllProjectTasks` returns tasks after the harness visibility filter, so a task hidden by that switch at startup loses its restored badge (deferred; before this change every badge was lost on restart). An offer reason with the same text as a `dev3 attention` reason on the same task is stored without that reason (deferred). An agent completion request replayed before settings load still rings no bell (the same race exists on main; unlike the merge-offer replay it is not gated on settings), so after a reload its card may show no badge while its strip shows the offer.

## Alternatives considered

A backend file plus RPC: much bigger and needs cross-client sync of badge state, which does not exist today.
