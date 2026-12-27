Partially superseded on 2026-12-27 by `decisions/2026/12/27/unsent-text-on-disk.md`. Unsent text is on disk, so only text that could not be saved holds a restart.

Partially superseded on 2026-12-23 by `decisions/2026/12/23/manual-restart-parks-agents.md`. While a restart a person asked for waits, no new turn starts, and typing or drafts hold only the restart itself.

Partially superseded on 2026-12-23 by `decisions/2026/12/23/async-subagents.md`. Subagents hold leases of their own, also after their parent's turn ended.

Partially superseded on 2026-12-21 by `decisions/2026/12/21/harness-planned-restart.md`. Active chats can yield their leases at a complete batch boundary.
Updated on 2026-12-23: the wait names its chats, see "The wait is shown as chats".

# App restarts wait for dev3 Agent work

## Context
dev3 Agent turns run inside the dev3 host process, unlike terminal agents that survive a restart in tmux. Every app-controlled restart (desktop `applyUpdate`, the headless `runSelfUpdate` behind the Update button, `dev3 update` via `remote.selfUpdate`, the silent `self-update-watch`, and the Move to Applications relaunch) could kill a running turn mid-tool-call. The update popover only warned.

## Decision
One host-side gate, `src/bun/restart-gate.ts` (`RestartGate`, singleton `restartGate`, helper `restartWhenIdle`). Work takes a lease keyed per conversation (`harness:<projectId>:<taskId>`, a background chat is its own key); every restart path calls `restartWhenIdle`, which runs the restart now when no lease is out and otherwise defers it. When the last lease is released the gate **seals in the same tick** and runs the restart once; a second request joins the pending one. Sealed: `admit()` refuses new work (`RestartSealedError`), `hold()` still lets a turn's last write land. A failed restart (thrown, or `restarting: false` with no `ok: true`) unseals, records `failure`, and reruns every drain refused while sealed (`whenUnsealed`). A restart that reports success but leaves the process alive for `RESTART_STUCK_MS` unseals too. No timeout ever bypasses the wait, and no dev3 Agent turn is cut off.

A deferred restart, and an unattended one (`update-auto`, `update-silent`) even with no work, also waits for the 30 s typing guard the update countdown already had: `fireWhenQuiet()` asks the injected `untilQuiet` probe and, while anyone typed in the last 30 s, stays **unsealed** (turns start, cancel works, state `typing: true`) and looks again on a timer; once quiet it seals in that same tick. The host probe is `msUntilClientsQuiet` (`focus-tracker.ts`) over every window's and remote tab's heartbeat `typingIdleMs` (keys, clicks, artifact input, a held key), and the renderer beats at once on a key or click (at most once a second), so the 2 s heartbeat period leaves no blind spot.

Leases live in `HarnessConversations` (`src/bun/harness/conversation.ts`), the one registry of in-process turns: `send()` admits synchronously with the `turns` reservation (covers startup, tools, live approvals, retry backoff, compaction, subagents) and releases only after the follow-up `drain()` of queued messages; `drain()` admits for its body so a turn hands its queue on without a zero; `board()` holds while the card move persists. `prepareHarnessHandoff` admits for the summary turn. Persisted questions and parked approvals end the turn, so they hold nothing; terminal agents never take a lease. While sealed, the composer's Send (`sendOrQueue`) and Enter (`steer`) file the message in the inbox, which boot rehydrate drains.

After the typing guard comes the **draft hold**: while any page reports `unsentDraft` the restart waits, unsealed, rechecking every second (state `drafts: N`), for every source including the silent one. The renderer registry `src/mainview/harness/unsent-drafts.ts` collects drafts from the composer (text, attachment-only paste chips, changed browse copies, an open edit box) and the Ctrl+S stash, plus a `sessionStorage` scan; only the boolean leaves the page, beaten at once when it flips. The host (`pagesHoldingDrafts`, `focus-tracker.ts`) drops a page on `pagehide` or after 3 min without a beat (a hidden window still beats about once a minute). An attended restart answers with `drafts`; the header then asks through `confirm()` ("Restart and Lose It"), and `discardDraftsAndRestart({clientId})` records consent as `{at, by}`, `by` being the agreeing page's heartbeat id. Consent covers only pages whose draft and last input are no newer than `at`; only page `by` gets 500 ms of slack, for its own click. Any later typing, a new draft in another tab, or the countdown's automatic restart re-holds it, and it never skips the agents wait. With nothing else holding it the gate still waits `CONSENT_SETTLE_MS` (2.5 s, state `restarting`, unsealed) before sealing, so a key pressed in another tab 100 ms after the agreement reaches the host first: a typing beat throttled inside its 1 s gap now goes out when the gap ends. `dev3 update` cannot ask, so it waits and says why.

The renderer follows `restartWaitChanged` (`useRestartWait`): the Update chip says "Waiting for N chats", its popover offers Cancel Restart, the launch-location gate shows the same wait.

### The wait is shown as chats
`RestartGate.state()` splits its leases by key: `harness:<projectId>:<conversationKey>` (built and parsed only by `chatWorkKey` / `chatOfWorkKey` in `src/shared/restart-wait.ts`) becomes `chats`, everything else (a message delivery, a reminder) is `other`. `working` is the number of `chats`, so the chip, the text and the rows can't disagree; what blocks the restart is still every lease. A new kind of non-chat work needs no UI change as long as its key has another prefix. What's new stays first in the popover, by the user's choice: the chats sit behind one row (`RestartBlockerList`) that opens them beside it, a sheet on a phone. Its rows are those chats plus this window's own drafts, resolved to tasks across all projects; a draft's text never reaches them. Terminal agents get their own line and are never added to the count, because they hold nothing. Opening a row only navigates, but it is a click, so it restarts the 30 s typing guard like any other.

## Risks
- Constant agent work starves the restart indefinitely: by design (no timeout); the user can cancel or quit.
- A forgotten draft holds an unattended update for as long as its window or tab stays open. That is deliberate and visible: the chip names the reason, the popover lists that window's chats with a link, and Cancel or Restart Anyway are one click away. A draft in another window is only counted, never listed, and a storage-only draft after a reload has no project to link to.
- The draft itself is still not kept across a restart the user agreed to: the main task chat's text lives only in memory, an added chat's and the stash in `sessionStorage`. Consent is the user saying that loss is fine.
- A keystroke still in flight on the wire when the gate looks (well under a second) is not seen. After an agreement that window is the 2.5 s pause; a page whose beat takes longer to arrive (a stalled remote link) can still lose text typed right after someone else agreed.
- Ordinary quit is untouched: it still quits (with its own confirm) and drops a pending restart.
- Another dev3 instance's turns on the same machine are not counted; only this host's.

## Alternatives considered
- Polling `isTaskWorking` board status: misses background chats, startup and the gap between queued turns, and counts terminal agents.
- Persisting drafts across the restart instead of holding: new long-lived storage of chat text, which the brief ruled out.
- A time limit on the draft hold: an automatic update would then throw away text without asking.
- Gating inside `updater.applyUpdate` only: misses headless, CLI and relaunch paths, and cannot defer (the RPC would block past its 2-minute timeout).
- Holding the gate in the run lock (`run-turn.ts`): too narrow, the turn's startup and its queued continuation run outside it.
