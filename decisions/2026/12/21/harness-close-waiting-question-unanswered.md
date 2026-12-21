# A waiting ask_user question can be closed without an answer

## Context
A dev3 Agent question waited until the user answered it from its card. A question that went stale (resolved in the conversation, obsolete after a change of plan) kept the task in Has Questions and held every queued agent message behind it, with no way out except answering something no longer true or restarting the chat. The brief: the user may dismiss it, the asking agent may withdraw its own with a short visible reason, history stays, nothing fabricates a reply or grants consent, and nothing closes it automatically.

## Investigation
A turn that ended on `ask_user` is over: the model cannot call anything until dev3 sends it a prompt, and other agents' messages wait behind the question (`drain`, `flushQueue`). A turn runs while the question waits only when a message goes beside it: the user's (`decisions/2026/12/21/harness-message-beside-waiting-question.md`) or, since `decisions/2026/12/21/harness-agent-messages-beside-waiting-question.md`, another agent's. So the agent's withdrawal has a real path exactly there: that turn already gets the waiting question and an aside note.

## Decision
- **User dismissal.** `dismissHarnessQuestion` → `HarnessConversations.dismissQuestion` (`src/bun/harness/conversation.ts`): only while no turn runs here, under the run lock, only when the named call id is the waiting question. It appends `question-dismissed` to `runs.jsonl`, moves the card out of Has Questions (`question-closed` board change, kept when a parked batch still waits), pushes `question-closed` to every open view and lets the queue go. Nothing is sent to the model then.
- **The model hears it once.** `untoldDismissal` (`src/bun/harness/ledger.ts`) finds a dismissal no reached run has carried; `turnQuestion` sends a `dismissed` question note with the next prompt and the run-start records `dismissalTold`. The note says no answer is coming and that it is not consent.
- **Agent withdrawal.** `askUserExtension` (`src/bun/harness/turn.ts`) registers `withdraw_question` only in a run beside a waiting question, bound to that question's call id; it takes a required reason (≤200 chars), is ungated like `ask_user`, and lets the agent ask anew afterwards. The aside note tells the model it exists. The run-end records `questionWithdrawn` only when it names the question that run carried (`run-turn.ts`).
- **An answer during a beside turn is queued, never refused.** `answer` (`conversation.ts`) keeps one answer per conversation in `queuedAnswers` while a turn of this dev3 runs beside the question, pushes `answer-queued`, and `sendQueuedAnswer` sends it at the top of the next drain round, before any message queued behind the turn; a stopped or failed turn drains with `answerOnly`, so only the answer goes. It is sent only to the call id it named: a question withdrawn, dismissed or replaced meanwhile drops it with `answer-dropped`, and the view says so. A parked batch keeps it waiting, so it never declines an approval the user did not see. A turn that already answers the question (`TaskTurn.answers`) refuses a second answer.
- **The badge goes with the question.** `question-closed` carries the question text and an `ended` change names a `withdrawn` one; `closedQuestionReason` (`board.ts`) turns it into the reason the question raised, and `withdrawTurnAttention` (`turn-attention.ts`) drops it from Focus Mode's queue and pushes `cliAttention { withdraw }`, which removes that one bell (`removeBellReason`) and leaves every other reason ringing.
- **One source of truth.** `pendingQuestion` and `questionCarried` ignore closed call ids; `closedQuestions` feeds the view, whose record shows "dismissed"/"withdrawn" with the agent's reason and never folds the next message in as an answer.

## Risks
- An older dev3 reading the same ledger skips the new record and still shows the question as waiting; the file stays readable both ways.
- Withdrawal needs a message beside the question first, the user's or another agent's; a stale question nobody writes to stays until dismissed.
- Dismiss is refused while a beside turn runs; answering is not, it queues.
- A queued answer lives in memory: a dev3 restart before the turn ends loses it, and the card takes an answer again. A turn run by another dev3 on the same chat still refuses the answer (`answered: false`), as the lock decides there.
- The withdraw tool card also shows in the stream, next to the record that carries the reason.

## Alternatives considered
- **Auto-dismiss when the user sends anything:** explicitly ruled out by the brief; a message beside a question is not a decision about it.
- **Withdrawal as a parameter of `ask_user`:** one tool for two opposite acts, and a beside run already refuses `ask_user`.
