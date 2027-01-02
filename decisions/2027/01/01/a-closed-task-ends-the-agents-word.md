# A closed task ends the agent's word on a topic

## Context

Topics stayed "In progress" long after their tasks were done, and the user archived them by hand.

## Investigation

A topic is on the agent either because something of the user's is in its hands (a message being answered, a decision being acted on or not yet handed to its task), or because the agent's latest message there says `next: agent`. The second is a claim nothing checks again. The stale topics were all of that kind, and one had got its last message after its task was closed.

## Decision

dev3 archives a topic when all of these hold: it is on the agent only by that claim; it names a task that the coordinator's own board holds; every variant of the task is completed or cancelled; the user's last word there (a message, an answer, an Undo of their close, or Ask again on a closed topic) is older than the latest close. Nothing there may wait: no open question, no unanswered message, no answer the agent has not read, and no action left to the user. A promise of a build or a pull request in that last message changes nothing.

It looks after board changes and whenever the conversation's topics may have changed, beside the close of a linked action (`src/bun/harness/topic-actions.ts`). The record carries what dev3 saw (`seen`), and the fold ignores it when the topic has moved since, so a racing message or a second process changes nothing. An older dev3 ignores the record. A task may reopen while the board is being read, before anything says so: dev3 closes only while the board's file is still the one it read, checked with no wait before the close, which covers another dev3's save too. It closes no such topic while a run is live, here or in another dev3, or a dead run's replies are still to be filed: a reply filed behind the close counts as late and would move nothing, even one that asks the user.

The host also says why a topic is on the agent (`work`), and the card shows that reason in place of "In progress". The message reason shows only while a run answers it.

## Risks

- A topic with no task link stays.
- An action the agent set without an event stays in the topic until the agent ends it, so such a topic is not archived even if the user did it.
- A word of the user's after the close keeps the topic.
- Work the agent starts by itself afterwards shows there again only with a new task link or a new message.

## Alternatives

- Check only at the moment a task is completed: a last message can come after it.
- Hide such topics when the view is drawn: no record, so the Archive, the counters and the agent would disagree.
- Keep the topic while its pull request was last seen open: dev3 stops refreshing it once the task closes.
- Let a model clean them up: it costs a run and may archive what still waits.
