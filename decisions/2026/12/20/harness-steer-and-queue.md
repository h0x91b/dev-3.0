# Steering a running dev3 turn, and the user's own queue

Extended on 2026-12-21 by `decisions/2026/12/21/steer-agent-messages-into-running-turn.md`: other agents' messages now steer a running turn too, instead of waiting for it to end.

Extended on 2026-12-22: with no run, Tab sends the draft through the same `send()` as Enter. It shares the
`harness-queue` binding, because two ids on one key would conflict and a remap would split them. A held key acts once
(`pressSpent` in `HarnessComposer.tsx`): after a send the stashed draft returns to the box, and a run this view missed
hands the draft back, so an auto-repeat would send or queue a message nobody asked for.

## Context

The user asked for Codex's model: Enter while the agent works steers the running turn, Tab queues for after it. The
composer could not send during a run at all (`canSend` needs `!running`, `HarnessConversations.send` throws busy); only
other agents' traffic queued, in the task inbox, drained as one turn when a run ended.

## Investigation

- pi's `AgentSession.steer(text, images)` queues a user message that the agent loop takes after the current tool batch,
  and again after every model reply, including the last one (`agent-loop.js`: `getSteeringMessages` after `turn_end`).
  So a steer typed while the final answer streams still lands in the same run, as one more model call.
- A Stop during a tool call does not drop a waiting steer: the aborted call's result ends the step, then pi takes the
  steer, then the next request aborts. Only a Stop while the model streams ends the loop before pi polls (the contract
  test `steer` covers both).
- pi expands `/skill:` commands and templates inside `steer`, so the text it stores may differ from what was sent, and
  its `_steeringMessages` bookkeeping matches by text, which repeats.

## Decision

- **Delivery by identity, not text.** The worker wraps `session.agent.steer` (`tagSteers` in `turn.ts`) and tags the
  message object pi builds while one steer at a time is queued; pi emits that same object in `message_start`, and the
  worker sends `steer_delivered` for it. `agent.steeringMode` is set to `"all"` per steer, never via
  `setSteeringMode`, which would write the account's pi settings.
- **One queue: the task inbox.** The user's messages join it as `from: "user"` entries with their images and paste
  pieces (`inbox.ts`), under the composer's limits and their own count/size bound; traffic keeps its 100k/2 MB bound,
  and a joined turn takes at most 100k characters of traffic.
- **At most once, like a turn's prompt.** `HarnessConversations.steerFiled` appends a ledger `steer` record before the
  worker hears of it; `inboxLedgerState` counts it taken unless its run's `run-end` lists it in `steersUndelivered`.
  `run-turn.ts` asks for that list (`undeliveredSteers`) as it writes `run-end`, and the callback marks the turn
  `closed`, so a steer arriving from then on is filed in the queue and never recorded against a run that already ended.
- **Order and grouping in a sidecar.** `queue.json` per task holds the user's order (ids) and the Send together flag;
  it is rewritten in place. Inbox files are never renamed (`~/.dev3.0` invariants); ids it does not name follow in
  arrival order, which is also what an older dev3 reads.
- **Edges the tray exposes** (review 2735). A drain claims its batch ids in memory before it awaits `send`
  (`HarnessConversations.claimed`), so taking back or editing a message a starting turn already holds is refused
  instead of sent anyway. A steer that reaches the host after the run ended goes to the queue, never to `send`, when a
  question or a parked batch waits: a message typed during a run answers nothing. A steer that arrives while the worker
  still loads the session is held in `turn.ts` and handed to pi just before the prompt, so pi takes it at the loop's
  first poll in the same run. Send now behind a question or an approval throws `HarnessQueueWaitsError`. Only a parked
  batch that can still run holds anything (review 2744): `approvalWaits` checks `approvalExpiry` in `steer`,
  `flushQueue` and the tray's `waitsFor`, so `queueView` is async while a batch is parked, and `pushQueued` numbers its
  pushes so a view that awaited the expiry never lands over a newer one.
- **Chips survive.** A steer with pastes records its pieces in the `steer` record; a queued message's pieces live in
  its inbox log record, and a joined turn's chips index across the whole turn (`user-parts.ts`). Stored steers come
  back with `steered: true`, matched by the recorded hash.

## Risks

- `tagSteers` relies on pi passing the steered message object through unchanged; a pi upgrade that clones it stops
  `steer_delivered`, and every steer would then be treated as undelivered and sent again after the run. The contract
  test fails first.
- A hard crash mid-run loses a steer pi never took (it is recorded as taken, at most once), as it loses that run's
  prompt. A graceful quit stops the turn and records it undelivered.
- `queue.json` is written in place, not atomically: a torn write reads as the default order with Send together on.
  Writing a temp file and renaming it in would touch the no-rename rule for `~/.dev3.0`, for little gain.

## Alternatives considered

- **Queue in the renderer** (as Codex's TUI does): images free, but lost on reload, invisible to a second browser in
  remote mode, and nothing flushes it when the view is closed.
- **A separate store for the user's queue**: two queues to order against each other, and agent traffic invisible in
  the tray. The inbox already had the at-most-once rules.
- **Matching delivery by text or by pi's `queue_update` counts**: breaks on skill expansion and on two equal messages.
- **pi's default one-steer-per-step**: several steers typed during one long tool call would land over several steps.
