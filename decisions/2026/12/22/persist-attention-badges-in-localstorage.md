# Attention badges persist in the renderer's localStorage

## Context

The red task-card badge lived only in renderer memory (`bellCounts` / `bellReasons` / `questionBells` in `src/mainview/state.ts`), so a restart, update or reload lost every unread badge.

## Decision

`useAppState` restores the three maps from the `dev3-attention-badges` key in a lazy `useReducer` initializer and writes them back when they change (`src/mainview/attention-badge-storage.ts`). Clearing and focus rules are unchanged. Because a task can move while the app is closed, `setTasks` now takes the User questions share off a task that left that column, as `updateTask` already did. `removeTask` keeps the badge, because it also fires for a cross-project move and for tasks hidden by a board switch. The backend replays pending completion offers on connect, so `announceCompletionOffer` (`src/mainview/App.tsx`) removes the offer's reason before adding it: a restored offer bell is not counted twice.

## Risks

Storage is per browser and per origin: the desktop app and a remote browser remember separately, and a remote address that changes starts empty. Windows or tabs sharing one storage overwrite each other, last write wins. Attention still queued by Focus Mode in the backend at shutdown is lost. A `dev3 attention --clear` or a withdraw pushed while no renderer is connected (closed remote tab, app window not loaded) is lost too, so the restored badge and its stale reason stay until the task is opened. A badge of a deleted task stays in storage, unseen (a few bytes). A task list fetched before a move into User questions but applied after its badge could take that fresh questions share off; the window is one fetch round trip.

## Alternatives considered

A backend file plus RPC: much bigger and needs cross-client sync of badge state, which does not exist today.
