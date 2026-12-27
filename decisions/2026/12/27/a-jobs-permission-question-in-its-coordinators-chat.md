# A task's permission question also shows in its coordinator's chat

## Context

`a-childs-question-goes-to-its-coordinator` brings a dev3 Agent task's `ask_user` question to the chat the user works
in. Its permission question (Ask mode: Run / Don't run) stayed in the task alone. A person who only talks to a
coordinator saw a job that stands still.

## Decision

- The coordinator's decision dock shows the same card, in full, with the task that asks named above it. It opens as tall
  as a decision sheet: the call must be read before Run.
- **One question, two places.** `getTaskApprovals` stores nothing: each read asks the tasks' own conversations for what
  waits now, and the answer goes through the task's own `decideHarnessApproval`, bound to the batch that was shown. An
  answer in either place closes both, and one given to a batch that changed runs nothing.
- **Only the user answers.** The coordinator's model is not told of it, not woken by it and has no tool for it.
- Which coordinator: the rule questions use (`coordinatorFor`), so the nearest live dev3 Agent coordinator above the
  task. Somebody else's code never asks there. A coordinator in a terminal has no dock, so the task asks as before.
- A question that expired, or whose task sleeps or is finished, is not listed.
- The page reads the list on news from other chats, and only while its own chat is a coordinator's (`null` otherwise).

## Alternatives

- A kind of `WAITING_CARD_KINDS`, as `waiting-cards-in-the-question-bar` foresaw: those name a card that lies somewhere
  in the chat. This one has no message in the coordinator's chat to scroll to.
- Forwarding it to the coordinator's agent to pass on: costs a turn, and an agent would stand between the user and Run.
