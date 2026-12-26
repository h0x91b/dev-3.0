# A dev3 Agent view follows a run that resumes under the same ID

Superseded in part on 2026-12-26 by `decisions/2026/12/26/everything-but-tab-steers.md`: a Send that meets a running turn steers it instead of answering `busy`.

## Context

A planned restart ends the process but not the run: `recoverAtBoot` resumes it under the same run ID. A chat reopened between boot and resume showed Send while the agent worked, and Send failed with "already running a turn".

## Investigation

The view retires every run in the history that is not active, so late events cannot reopen a finished run. Read in that gap, the paused run looks finished, and every event after the resume was dropped. The lock and the host were right; only the view was wrong, and remounting it cleared the retired set. A real worker with a fake provider reproduced it in Chromium and WebKit.

## Decision

- `HarnessConversation.resumingRunId` names a planned run that has not resumed yet. `useHarnessConversation` never retires it, and the host's active run always overrides the retired set.
- An event from an unknown active run, a reconnect or a refused Send rereads the conversation instead of guessing.
- `sendHarnessMessage` answers `{ busy: true }` for a turn this host is running. The composer keeps the draft and offers Steer and Queue. It never converts Send into either one: that choice belongs to the user.
- A turn held by another dev3 process queues the message. This process does not try to send that queue (`runLockElsewhere`): the attempt could only fail, and hid the waiting messages meanwhile.
- A run waiting to resume, or running in another dev3 process, does not mark the queue as stopped, and a starting run pushes the waiting queue, so an open tray never says a Stop paused it while the agent works.
- When a new message closes a planned run before it resumes, `run-turn.ts` carries that run's pending steers into the next turn.

## Risks

Every reconnect costs one conversation read. An older host sends no `resumingRunId`, but the active-run override still recovers the view on the next read.

## Alternatives considered

- Give the resumed run a new ID: breaks inbox ownership, which is keyed by run ID.
- Stop retiring runs: late events would reopen finished runs.
- Poll the host: hides the missed event and still leaves a stale window.
