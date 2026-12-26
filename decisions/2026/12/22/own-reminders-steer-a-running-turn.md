# The agent's own reminders steer a running harness turn

Superseded in part on 2026-12-26 by `decisions/2026/12/26/everything-but-tab-steers.md`: `dev3 pr watch` notices, hand-offs and unsigned messages no longer wait for the run to end.

Superseded in part on 2026-12-26 by `decisions/2026/12/26/user-reviews-steer-a-running-turn.md`: the user's "Send later" steers once it is due, and a message of theirs that a crash returned goes into the resumed run.

Superseded in part on 2026-12-26 by `decisions/2026/12/26/resume-after-a-harness-crash.md`: a run that took a steer continues when its worker dies.

## Context

A dev3 Agent that scheduled `dev3 message --in` to itself found the reminders under "Up next" as anonymous "Agent message"
rows whenever they came due during a run. They reached the model only in the next run, joined with the user's Tab queue.
`decisions/2026/12/21/steer-agent-messages-into-running-turn.md` steers only messages with a recorded sender, and a
self-message has none (`resolveAgentMessageSource` returns null for the sender's own task).

## Investigation

- Reproduced with the real CLI, scheduler, worker and pi against a fake provider. Two reminders with the same opening words
  were two messages with two ids; the row showed only the text, because the subject was not recorded.
- Reply reminders take the same path. `task_watch` wakes do not: they are sent only while the conversation is idle.
- A real duplicate was possible: `fireQueuedMessage` delivers and only then takes the message off the task's queue, so a
  crash in between, or two apps on one data directory, filed it twice.
- A message another dev3 process filed was not noticed by the process running the turn until that turn ended.

## Decision

- `message.schedule` and `message.send` stamp `ScheduledMessage.selfReminder` only when a dev3 conversation of the task
  proves itself (`DEV3_AGENT_PROOF` or a chat proof) and the message goes back to it. The user's "Send later", an unproven
  caller and messages queued before this change stay unsigned and keep waiting for the run to end.
- `harnessMessageOrigin` records a stamped message, and every reply reminder, as `from: { kind: "reminder" }`. The existing
  `steerAgentMessages` path then does the rest: next safe step, compaction, backoff, approvals, Stop, the ledger.
- The model reads it inside `<dev3-ai-message><from-reminder>` (`wrapReminderMessage`), which says it is not the user, grants
  no permission and answers no question. A terminal agent still gets the plain text.
- The scheduled message's id is the inbox id. `HarnessConversations.enqueue` files nothing for an id that waits or that a run
  took, and `readInbox` reads two files with one id as one message.
- After a hard dev3 crash, boot (or the next turn's start) runs `returnLostSteers` (`lost-steers.ts`) under the run lock: a
  steer the stored conversation does not hold gets a `steers-returned` ledger record and waits in the queue again. pi stores a
  message before it asks the model, so a missing one was never acted on. The verified crash continuation then goes on and takes it.
- An automatic retry says it is waiting before the run counts as started, and hands steers over only once the worker has the run.
- While a turn runs, its host lists the inbox once a second (`INBOX_WATCH_MS`) and steers what another process filed.

## Risks

- When only the worker dies, a run that took any steer is not retried by itself (`!entry.steers.size`). Own reminders now
  count; the chat waits for the user, and what pi had not taken is back in the queue (`worker-lost` in `crash-driver.ts`).
- `returnLostSteers` leaves every steer of the run taken when it has a doubt (unreadable history, a stored message no record
  explains, such as an expanded `/skill:`), so such a crash can still lose one: at most once wins over a repeat.
- An older dev3 ignores `steers-returned`. The next run's `run-end` for the dead run repeats it as `steersUndelivered`, which it reads.
- Messages from dev3 itself without a sender, such as `dev3 pr watch` notices and hand-offs, still wait for the run to end.
- An older dev3 on the same data ignores `selfReminder` and queues the reminder as before.

## Alternatives considered

- **Steer every unsigned message**: would also steer the user's "Send later", descriptions and hand-offs.
- **Present it as a message from the same task's agent**: it would read as a peer, or as a coordinator on a coordinator task.
- **Take the message off the queue before filing it**: a crash in between loses the reminder.
- **Hand every unfinished steer back after a crash**: repeats one the model already acted on.
- **`fs.watch` on the inbox**: unreliable across platforms, and one directory listing a second costs nothing noticeable.
