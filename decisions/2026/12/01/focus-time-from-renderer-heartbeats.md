# Focus time from per-client renderer heartbeats

Superseded in part on 2026-12-04 by `decisions/2026/12/04/focus-time-board-artifact-reading.md`: board time counts per project, artifact-frame input counts, and the idle threshold is 180s.

## Context

`FocusTracker` credited `Task.focusMs` only when the global `appForeground` flag was set, the global active context had a task, and the host's `HIDIdleTime` was under 60s. Someone working through the remote web UI from another machine or a phone never touches the host's HID, so every interval was dropped. The two globals are also last-writer-wins across windows: a desktop window blurring after a remote tab focused cleared the foreground flag the tab had just set.

## Decision

Each renderer already beats every 2s (`src/mainview/renderer-heartbeat.ts`) with a per-page-load `clientId`, `focused`, `visible` and `desktop`, and says goodbye on `pagehide`. The beat now also carries `inputIdleMs` (ms since the page last saw `keydown`/`input`/`pointerdown`/`pointermove`/`wheel`, captured on `window` so a terminal that stops propagation still counts) and the `projectId`/`taskId` on screen (`onScreen`, written by App.tsx). A `pointermove` that leaves the cursor's screen position unchanged is ignored: browsers fire one when content scrolls under a still cursor, and terminal output scrolls constantly. A page starts idle, so a watchdog reload is not attention; `scroll` is not input because output scrolls too. `focus-tracker.ts` keeps the latest beat per client (`recordClientBeat`, fed by the `rendererHeartbeat` handler), drops clients silent for 10s, and `shouldCreditFocus` credits the one focused, visible client with a task whose idle is lowest and within the threshold. A desktop window's idle is the less of host HID and its own input idle; a remote tab's is its own input idle only. The tracker no longer reads `isAppForeground`/`getActiveContext`, which stay as they were for their other consumers.

## Risks

- Ids from remote tabs are untrusted; `sampleClients` keeps only strings, since the flush path assumes them.
- The task id now rides on the heartbeat. It stays in memory: `freezeBeat` whitelists what reaches the freeze-diagnostics file, and the watchdog logs named fields only.
- Input inside an artifact iframe is not seen by the parent page. A desktop window still has HID; a remote tab reading an artifact counts as idle after 60s.
- Off macOS a desktop window used to count while focused regardless of input (HID unknown). It is now gated on its own input idle, like macOS.
- `dev3 ui state` still reports host HID idle and the global foreground flag, so it can call a remote-only user away.

## Alternatives considered

- **A clientId on `setWindowForeground`/`setActiveContext` plus a new throttled input RPC**: three RPCs to change and two registries, and closed windows would need their own pruning. The heartbeat already has identity, liveness and a goodbye.
- **One global "last client input" timestamp, min'd with HID**: fixes the idle half but keeps last-writer-wins focus/context, and lets a phone's input vouch for a stale desktop context.
- **Applying host HID to remote tabs too** (a literal min for every client): someone at the host in another app would keep crediting a focused tab on another device nobody is touching.
