# ask_user is async by default; a blocking wait ends once, at five minutes

> Superseded in part on 2026-12-24 by `decisions/2026/12/24/coordinator-topics.md`: in a coordinator's chat the agent may also settle a question with a literal quote of the user, checked by the host.

## Context
`ask_user` ended the agent's turn: one question at a time, nothing beside it in the same message, and the user's silence stopped all work, related or not. The user approved a hybrid: `async` omitted or true returns at once and the agent goes on; `async: false` holds the turn, with a mandatory five-minute limit.

## Investigation
- The old question lived on a run (`run-start.question` / `run-end.question`), so a second one, or an answer during a run, had nowhere to be stored. The answer waited in a separate file with its own crash window.
- pi stores a tool result only when it takes it, and a steer only at its next step. "The host sent it" and "the model has it" are therefore two events, and a crash between them loses the answer unless the host can tell them apart.
- An older dev3 ignores ledger record types it does not know, so new records are safe beside it.

## Decision
- **Questions are ledger records** (`src/bun/harness/questions.ts`): `question-asked`, `-answered`, `-timeout`, `-closed`, `-wait-over`, `-told`, `-notice`, each naming a stable id (`q-…`, never the provider's call id). The first record that settles a question wins: whoever writes re-reads the ledger, and that alone decides an answer against the timeout, a second click and another dev3 process.
- **The host owns the wait** (`question-desk.ts`): it stores the question, times it, and answers the worker's one pending call (`ask-user.ts`, `host-calls.ts`). Nothing polls and no model request runs meanwhile. The limit counts from the moment the question is stored and shown. At the limit it reads the idle time first (2 s at most), then writes one timeout and tells the call by that record's own notice, so an answer from any dev3 before the record ends the wait as an answer, and one after it goes as a message of its own. The question stays open.
- **What the agent must hear is a notice with an id**, told exactly once: by the waiting call's result, by a steer into the running turn, by one turn of its own when idle, or by the note at a run's start. A dismissal never starts a turn. An answer a crashed run took and pi never stored goes again under a new notice id.
- **Only the card answers.** A typed message, a steer or a peer's message beside a question carries a note listing the open ones by id. Every text the model gets says that silence is never permission.
- **An open question holds nothing back.** The user's queue, unsigned traffic, `/compact` and Task Watch wakes go beside it. A parked approval still holds everything.
- **Approvals are unchanged.** A gated call beside a question is gated as anywhere; the question waits with its batch. Before, the question blocked such a call outright.
- **Idle time is reported only when measured** (`userIdleSeconds`), and named as input on the computer dev3 runs on, never as the user being away.
- **Restart:** `reconcile` runs before anything else at boot. A deadline with time left keeps it, one that passed is written once. Old `run-end.question` records and `queued-answer.json` are read and turned into the new records.
- At most eight questions are open; asking an open one again returns its id.

## Risks
- A blocking wait counts as running work, so an app restart waits for it, up to five minutes. Stop ends the wait at once.
- An older dev3 beside this one does not show the new questions. An answer given in another dev3 process reaches a live wait at its deadline, not at once.
- If the ledger cannot be written at the deadline, the call is released anyway, and the timeout may be told once more later.
- Idle time is known on macOS only.

## Alternatives considered
- **Blocking by default:** the model that forgets the flag would stop for five minutes; the reverse mistake costs nothing.
- **Extending the old run-bound question to a list:** each run would copy the whole list, and an answer during a run would still need a second store.
- **Repeating the timeout or resending the question:** wakes a model that has nothing new to act on, and pays for it.
- **Ending the wait on any typed message:** that is how unrelated words used to become an answer.
