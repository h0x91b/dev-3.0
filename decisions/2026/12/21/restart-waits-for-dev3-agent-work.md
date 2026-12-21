# App restarts wait for dev3 Agent work

## Context
dev3 Agent turns run inside the dev3 host process, unlike terminal agents that survive a restart in tmux. Every app-controlled restart (desktop `applyUpdate`, the headless `runSelfUpdate` behind the Update button, `dev3 update` via `remote.selfUpdate`, the silent `self-update-watch`, and the Move to Applications relaunch) could kill a running turn mid-tool-call. The update popover only warned.

## Decision
One host-side gate, `src/bun/restart-gate.ts` (`RestartGate`, singleton `restartGate`, helper `restartWhenIdle`). Work takes a lease keyed per conversation (`harness:<projectId>:<taskId>`, a background chat is its own key); every restart path calls `restartWhenIdle`, which runs the restart now when no lease is out and otherwise defers it. When the last lease is released the gate **seals in the same tick** and runs the restart once; a second request joins the pending one. Sealed: `admit()` refuses new work (`RestartSealedError`), `hold()` still lets a turn's last write land. A failed restart (thrown, or `restarting: false` with no `ok: true`) unseals, records `failure`, and reruns every drain refused while sealed (`whenUnsealed`). A restart that reports success but leaves the process alive for `RESTART_STUCK_MS` unseals too. No timeout ever bypasses the wait, and no dev3 Agent turn is cut off.

A deferred restart, and an unattended one (`update-auto`, `update-silent`) even with no work, also waits for the 30 s typing guard the update countdown already had: `fireWhenQuiet()` asks the injected `untilQuiet` probe and, while anyone typed in the last 30 s, stays **unsealed** (turns start, cancel works, state `typing: true`) and looks again on a timer; once quiet it seals in that same tick. The host probe is `msUntilClientsQuiet` (`focus-tracker.ts`) over every window's and remote tab's heartbeat `typingIdleMs` (keys, clicks, artifact input, a held key), and the renderer beats at once on a key or click (at most once a second), so the 2 s heartbeat period leaves no blind spot.

Leases live in `HarnessConversations` (`src/bun/harness/conversation.ts`), the one registry of in-process turns: `send()` admits synchronously with the `turns` reservation (covers startup, tools, live approvals, retry backoff, compaction, subagents) and releases only after the follow-up `drain()` of queued messages; `drain()` admits for its body so a turn hands its queue on without a zero; `board()` holds while the card move persists. `prepareHarnessHandoff` admits for the summary turn. Persisted questions and parked approvals end the turn, so they hold nothing; terminal agents never take a lease. While sealed, the composer's Send (`sendOrQueue`) and Enter (`steer`) file the message in the inbox, which boot rehydrate drains.

The renderer follows `restartWaitChanged` (`useRestartWait`): the Update chip says "Waiting for N agents", its popover offers Cancel Restart, the launch-location gate shows the same wait.

## Risks
- Constant agent work starves the restart indefinitely: by design (no timeout); the user can cancel or quit.
- An unsent composer draft is not kept across a restart: the main task chat's text lives only in memory, an added chat's and the Ctrl+S stash in `sessionStorage`, which a desktop relaunch does not promise to keep. The typing guard covers someone typing, not a draft left sitting; the waiting popover says so. Holding the restart on any non-empty draft was not done, because a forgotten draft would hold an unattended update forever.
- A keystroke still in flight on the wire when the gate looks (well under a second) is not seen.
- Ordinary quit is untouched: it still quits (with its own confirm) and drops a pending restart.
- Another dev3 instance's turns on the same machine are not counted; only this host's.

## Alternatives considered
- Polling `isTaskWorking` board status: misses background chats, startup and the gap between queued turns, and counts terminal agents.
- Gating inside `updater.applyUpdate` only: misses headless, CLI and relaunch paths, and cannot defer (the RPC would block past its 2-minute timeout).
- Holding the gate in the run lock (`run-turn.ts`): too narrow, the turn's startup and its queued continuation run outside it.
