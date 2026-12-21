# A waiting ask_user question can be closed without an answer

## Context
A dev3 Agent question waited until the user answered it from its card. A question that went stale (resolved in the conversation, obsolete after a change of plan) kept the task in Has Questions and held every queued agent message behind it, with no way out except answering something no longer true or restarting the chat. The brief: the user may dismiss it, the asking agent may withdraw its own with a short visible reason, history stays, nothing fabricates a reply or grants consent, and nothing closes it automatically.

## Investigation
A turn that ended on `ask_user` is over: the model cannot call anything until dev3 sends it a prompt, and other agents' messages wait behind the question (`drain`, `flushQueue`). The only turn that runs while the question waits is one the user sends beside it (`decisions/2026/12/21/harness-message-beside-waiting-question.md`). So the agent's withdrawal has a real path exactly there: that turn already gets the waiting question and an aside note.

## Decision
- **User dismissal.** `dismissHarnessQuestion` → `HarnessConversations.dismissQuestion` (`src/bun/harness/conversation.ts`): only while no turn runs here, under the run lock, only when the named call id is the waiting question. It appends `question-dismissed` to `runs.jsonl`, moves the card out of Has Questions (`question-closed` board change, kept when a parked batch still waits), pushes `question-closed` to every open view and lets the queue go. Nothing is sent to the model then.
- **The model hears it once.** `untoldDismissal` (`src/bun/harness/ledger.ts`) finds a dismissal no reached run has carried; `turnQuestion` sends a `dismissed` question note with the next prompt and the run-start records `dismissalTold`. The note says no answer is coming and that it is not consent.
- **Agent withdrawal.** `askUserExtension` (`src/bun/harness/turn.ts`) registers `withdraw_question` only in a run beside a waiting question, bound to that question's call id; it takes a required reason (≤200 chars), is ungated like `ask_user`, and lets the agent ask anew afterwards. The aside note tells the model it exists. The run-end records `questionWithdrawn` only when it names the question that run carried (`run-turn.ts`).
- **One source of truth.** `pendingQuestion` and `questionCarried` ignore closed call ids; `closedQuestions` feeds the view, whose record shows "dismissed"/"withdrawn" with the agent's reason and never folds the next message in as an answer.

## Risks
- An older dev3 reading the same ledger skips the new record and still shows the question as waiting; the file stays readable both ways.
- Withdrawal needs the user to write beside the question first; a stale question nobody writes to stays until dismissed.
- Dismiss is refused while a beside turn runs, as answering is: the card waits for that turn.
- The withdraw tool card also shows in the stream, next to the record that carries the reason.

## Alternatives considered
- **Let coordinator or agent messages go beside the question** so the agent could withdraw on its own: it reopens the rule that only the user's words reach a waiting question, so it stays out of this change.
- **Auto-dismiss when the user sends anything:** explicitly ruled out by the brief; a message beside a question is not a decision about it.
- **Withdrawal as a parameter of `ask_user`:** one tool for two opposite acts, and a beside run already refuses `ask_user`.
