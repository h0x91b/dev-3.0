# A click made while dev3 waits to restart is kept and sent once after it

## Context

While a restart a person asked for is pending, no new turn starts. A click on an inline task button was refused, and the user had to remember to click again after the update. The rule was "now or not at all" (`decisions/2026/12/22/inline-task-message-button.md`). The user decided on 2026-12-27: remember the click, send it by itself after the restart, with a Cancel button.

## Decision

- **Held is a state of the attempt, on disk.** The click's result becomes `held` with the process that keeps it. The card says it waits and offers Cancel. No list of what waits on the user names it.
- **One release.** `RestartGate.whenReopened` sends it when the restart is cancelled or fails; `releaseHeldOffers` sends it at the next boot, after the tasks are put right. A dev3 that still runs keeps its own held clicks: the new one looks again every 3 seconds until it has gone.
- **Exactly once across a crash.** The release takes the next numbered claim, marked `held`. It hands the text to the recipient's inbox under the offer's own id, and an inbox takes an id once. So a claim whose process died is sent again, and arrives once. Every other claim without a result stays "unknown" and is never repeated.
- **One at a time for each task, the older offer first.** The next one is checked once the turn of the one before is on record. Sent together, both passed the check: the chat had not moved yet.
- **Cancel takes the same next claim**, so either the send or the cancel wins. The card then has its button back, and nothing reminds the user of it.
- **Checked again before it goes.** The recipient has to be as it was when offered, as for any click. If it moved on, or the account cannot send, nothing goes: the card says why, the chat lists it as waiting on the user until put away, and the task gets the attention badge.

Only a message to a dev3 chat is ever held. An answer to a question is recorded during the wait, and typing into a terminal starts no dev3 turn.

## Risks

- An older dev3 started after the update finds `held` and does nothing: the message does not go, and its card shows no button.
- Two held messages to one task: the first moves the chat on, so the second is outdated, exactly as with two clicks in a row.
- If the recipient's own queue goes first after the restart, the held message is outdated and waits on the user.

## Alternatives considered

- **File it in the recipient's queue at the click.** Nothing would check that it still fits, and Cancel would be in the other chat.
- **Retry from the window.** A closed window or a relaunched app would lose the click.
- **Repeat the ordinary send after a crash.** It has no id, so it could go twice.
