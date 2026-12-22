# A message beside a waiting ask_user question is not its answer

Superseded on 2026-12-22 by `decisions/2026/12/22/ask-user-async-by-default.md`: a question no longer ends the turn, several can be open, each has its own ledger record and id, and Tab and unsigned traffic no longer wait. Still true: only the card answers.

Superseded in part on 2026-12-21 by `decisions/2026/12/21/harness-agent-messages-beside-waiting-question.md`: other agents' signed messages no longer wait for the answer; they go beside the question too, with a note naming them another agent's. Tab and unsigned traffic still wait.

## Context
dev3's own harness ends a turn on an `ask_user` question, and the tool result told the model that the user's next message is the answer. The composer's placeholder asked for the answer and "Other…" focused it, so anything typed there answered the question, and the next run's start erased it from the ledger (`pendingQuestion` read only the newest run's end). A user who wanted to say something unrelated could not keep the question open.

## Investigation
The model cannot tell the two apart: the answer and an unrelated message both arrive as plain user messages after the question. Keeping the card open in the UI alone would only be cosmetic, because the model would still read the message as the answer. pi's `before_agent_start` already carries dev3's own context after the prompt (the response-style message), so a marker can travel the same way without changing what the user typed.

## Decision
- A send while a question waits starts a normal run "beside" it. `turnQuestion` (`src/bun/harness/conversation.ts`) records the question on that run's `run-start` (`question`), and `pendingQuestion` (`src/bun/harness/ledger.ts`) reads `end.question ?? start.question`, so the same question survives the run, a stop, a failure or a crash, until the user answers it.
- A beside run cannot ask a second question: `askUserExtension` (`src/bun/harness/turn.ts`) gets the waiting question and fails the call with `askUserWaitingReason` ("Not asked: your earlier question … still waits"), so the run goes on and the batch rule does not fire. One waiting question, no queue.
- The run carries a hidden `dev3.question-note` custom message (`src/bun/harness/question-note.ts`) right after the prompt: "not the answer, the question stays open, the answer will come marked". An answer to a question that a beside run carried gets an "is their answer" note. A question answered right after it was asked gets no note, as before.
- The answer comes only from the card: `answerHarnessQuestion` takes an option index or free text and validates it against the waiting question (`HarnessQuestionStaleError`). The card has its own answer field with a draft kept per task and question. The composer always steers. Its answers wait while a beside run is going; Tab and agent messages still wait for the answer.
- The run's end reports the carried question to the board with `carried: true` (`ended`, `src/bun/harness/conversation.ts`). `harnessBoardMove` (`src/bun/harness/board.ts`) keeps the card in Has Questions and raises no second alert for that question; a failure or a parked batch still alerts.
- The transcript reads the notes back (`message.question` = aside/answer), so the record folds the real answer, not the aside.

## Risks
- The note is a user-role message, so it carries less weight than system text. A model may still ask the question again; the contract test pins the wording that reaches it.
- A mid-turn steer into a beside run carries no note of its own (the run's first message already has it).
- The model is told why its second question was refused, but it may still try again in the same run; each attempt is refused the same way.
- Editing a message drops the question only when the question was asked after the edited message (`editDropsQuestion`); that is a heuristic over the transcript order.
- The card answers with text only, with no attachments.

## Alternatives considered
- **Defer the composer message until the question is answered:** no redesign, but the brief needs the message delivered now, and a deferred message is exactly the "cosmetic retention" it rules out.
- **An answer mode in the composer (a toggle or a prefix):** one field for two meanings breeds mode errors, and the bug was such an error.
- **Rewrite the user's prompt with a prefix:** it would show in the transcript and in edits as words the user never typed.
