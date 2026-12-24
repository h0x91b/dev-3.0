# A reply reminder is an entry in its sender's scheduled queue, claimed when it is typed

Superseded in part on 2026-12-23 by `decisions/2026/12/23/reply-reminders-end-by-explicit-resolution.md`: a message back no longer ends a reminder, only a delivered final reply with its `--resolve <id>` does, and the task's main agent no longer answers for an agent that is gone.

## Context
Coordinators asked a child something, the child went quiet, and nobody noticed. `dev3 message --remind-me-in <duration|never>` gives the sender one reminder when no message comes back. The user fixed the rules: two things end it (any message back from that agent, a manual cancel), no polling, no reply protocol, no second scheduler.

## Investigation
- A fired message is not typed at once: it waits in memory for about 15 s of quiet, or for hours behind an open prompt. Removing it from disk at fire time loses it to a restart and lets a reply in that window come too late.
- The hold calls `verify` right before typing, and may call it again when the pane was busy.
- A native pane owned by another dev3 process cannot run our `verify` at release.

## Decision
- **Stored on the sender** as a `ScheduledMessage` with `replyReminder` (`src/bun/reply-reminders.ts`). The existing tick, `--list`, `--cancel` and restart handling apply, and the recipient's record never holds the private note. `replyReminder` is the type marker: the card chip, the message list and the 20-message cap skip such entries.
- **Claimed at typing time.** `fireReplyReminder` keeps the record until `verify` takes it under the tasks-file lock. A reply or cancel during the hold just removes it, and the held copy withdraws without a toast (`HELD_MESSAGE_WITHDRAWN`). Two processes can both hold it, one types it. For a dev3 conversation or a peer-owned native pane it is claimed before the hand-over.
- **Matched on agents, not tasks.** The recipient's process (or conversation) is recorded at send. A reply counts from that agent, or its resumed session; once it is gone, the task's main agent answers for a message that was not addressed with `--agent`. The reply must reach the agent that set the reminder.
- **`withReminderLock`** orders a send that sets a reminder, the reply to it and the deadline within one process.
- **With `--in`/`--at`** the reminder waits for the delivery of that message (`awaitingMessageId`) and is dropped with it. Until then a message from that agent is not an answer.
- **A coordinator must choose**, enforced in the app on the verified role before anything is sent. Reply commands dev3 prints for a coordinator carry the slot `--remind-me-in "<1h|never>"`, which is refused unfilled.
- **The note goes to one proven agent.** `--remind-me-text` is refused when the sender cannot be identified, `--list` shows it to its author only (`ownNotes`), and the pane is checked for that same agent right before typing. Where no such check is possible (a peer-owned pane) the reminder says the note was left out. It is not logged: the message log can be copied to a shared folder.

## Risks
- A crash in the moment between the claim and the typing loses the reminder. It never repeats.
- An older dev3 running on the same data does not end reminders on a reply, and delivers the stored text without the note.
- Where the sending agent cannot be proven (Windows, some wrappers), the pane it reported, then the task's main agent, decides.
- The note is hidden from other agents' listings, not encrypted: it is plain text in `tasks.json`.
- Finishing or resetting the sender's own task clears its queue, reminders included.

## Alternatives considered
- **On the recipient's queue.** Exposes the note, and the recipient finishing would clear the reminder.
- **A separate store and timer.** Another scheduler to keep restart-safe, for the same record.
- **Claim at fire time.** Simpler, but loses the reminder to a restart and lets a late reply arrive next to it.
