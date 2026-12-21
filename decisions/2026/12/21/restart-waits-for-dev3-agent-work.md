# App restarts wait for dev3 Agent work

## Context
dev3 Agent turns run inside the dev3 host process, unlike terminal agents that survive a restart in tmux. Every app-controlled restart (desktop `applyUpdate`, the headless `runSelfUpdate` behind the Update button, `dev3 update` via `remote.selfUpdate`, the silent `self-update-watch`, and the Move to Applications relaunch) could kill a running turn mid-tool-call. The update popover only warned.

## Decision
One host-side gate, `src/bun/restart-gate.ts` (`RestartGate`, singleton `restartGate`, helper `restartWhenIdle`). Work takes a lease keyed per conversation (`harness:<projectId>:<taskId>`, a background chat is its own key); every restart path calls `restartWhenIdle`, which runs the restart now when no lease is out and otherwise defers it. When the last lease is released the gate **seals in the same tick** and runs the restart once; a second request joins the pending one. Sealed: `admit()` refuses new work (`RestartSealedError`), `hold()` still lets a turn's last write land. A failed restart (thrown, or `restarting: false` with no `ok: true`) unseals, records `failure`, and reruns every drain refused while sealed (`whenUnsealed`). A restart that reports success but leaves the process alive for `RESTART_STUCK_MS` unseals too. No timeout ever bypasses the wait and nothing is interrupted.

Leases live in `HarnessConversations` (`src/bun/harness/conversation.ts`), the one registry of in-process turns: `send()` admits synchronously with the `turns` reservation (covers startup, tools, live approvals, retry backoff, compaction, subagents) and releases only after the follow-up `drain()` of queued messages; `drain()` admits for its body so a turn hands its queue on without a zero; `board()` holds while the card move persists. `prepareHarnessHandoff` admits for the summary turn. Persisted questions and parked approvals end the turn, so they hold nothing; terminal agents never take a lease. While sealed, the composer's Send (`sendOrQueue`) and Enter (`steer`) file the message in the inbox, which boot rehydrate drains.

The renderer follows `restartWaitChanged` (`useRestartWait`): the Update chip says "Waiting for N agents", its popover offers Cancel Restart, the launch-location gate shows the same wait.

## Risks
- Constant agent work starves the restart indefinitely: by design (no timeout); the user can cancel or quit.
- A deferred restart fires the moment the last turn ends, even if the user is typing; an unsent composer draft is not persisted across the restart.
- Ordinary quit is untouched: it still quits (with its own confirm) and drops a pending restart.
- Another dev3 instance's turns on the same machine are not counted; only this host's.

## Alternatives considered
- Polling `isTaskWorking` board status: misses background chats, startup and the gap between queued turns, and counts terminal agents.
- Gating inside `updater.applyUpdate` only: misses headless, CLI and relaunch paths, and cannot defer (the RPC would block past its 2-minute timeout).
- Holding the gate in the run lock (`run-turn.ts`): too narrow, the turn's startup and its queued continuation run outside it.
