# A dev3 Agent is reminded of the user on the meter line, not by a message or a timer

## Context

In an ordinary dev3 Agent chat, a long turn showed screens of thoughts and tool groups, and a ten-minute command showed nothing at all. The user asked for meaningful updates on any kind of work without extra model calls, invented progress or a broken prompt cache.

## Investigation

- pi ends a run on a reply without a tool call. An agent told only to "send an update" would stop working to do it, so an update must never be a message of its own.
- The chat draws every text block the same way, in the middle of a turn or at its end, cards included. HTML comments show as text; only blanks, invisible characters, an empty fence and link definitions leave no trace.

## Decision

- **Rules**: `HARNESS_PROGRESS_RULES` (`src/shared/harness-progress.ts`), a pi section of its own (`dev3_progress`). Not in the protocol body, which is capped and shared with coordinators. A task that becomes a coordinator loses the section on its next turn.
- **Reminder**: one clause at the end of the meter line, due after 6 tool batches or 75 seconds without a visible update (`src/bun/harness/progress.ts`). Its words are stored in that call's stamp, so a sent line never changes.
- **The work comes first**: both texts call the update optional, put it beside the next useful call in the same message, and say to skip it if it would interrupt. dev3 adds no message, forces no call and does not continue a turn that ended. The contract test runs one job without the protocol, with every reminder heeded and with every one ignored: same steps, same side effects, same number of requests.
- **Counting**: batches and past reminders are read from the session's branch, within the turn its stamps name. Time is the run's own, and stops while the user is asked or a retry waits. A message is one batch, however many calls it makes.
- **Limits**: each ignored reminder doubles the wait, and three is the most. None on a run's first call, on a line that asks for a context cleanup, in `/compact`, or in a turn started by discussions alone. That turn keeps the rules, so the prompt stays the same.
- **Scope**: `harnessProgressCadence` gives a cadence to tasks without a type and on the user's own code. The turn request carries the cadence itself, so a later setting only picks other numbers on the host.

## Risks

- Nothing can be said while a command blocks the agent: the update comes before it and after it.
- A reminder is text. The tests prove that it is delivered and that dev3 itself changes nothing of the work, not how a real model reacts: one may ignore it, or still report without a call and so end its turn. dev3 does not continue such a turn, because it cannot tell it from a finished one.
- Open chats pay for the new section once: appended where the model takes system text in place, one uncached prompt elsewhere.
- An approval that a shell command waits for (`dev3 task move --status completed`) counts as work.

## Alternatives considered

- **A timer that wakes the model**: extra calls, and it cannot interrupt a running command anyway.
- **A steer message**: may keep a finished run going for one more call, and stays in the chat as a message.
- **An optional skill**: the agent that forgets to report also forgets to load it.
- **Status lines written by dev3**: the running command is already on screen; what is missing is its meaning.
