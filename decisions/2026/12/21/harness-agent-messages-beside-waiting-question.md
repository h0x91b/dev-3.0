# Other agents' messages reach a dev3 Agent while its question waits

Superseded in part on 2026-12-22 by `decisions/2026/12/22/ask-user-async-by-default.md`: every message, not only signed ones, now goes beside an open question, the asking run takes steers too, and an answer clicked during a run is taken at once.

## Context

A waiting `ask_user` question held every queued agent message: `drain` returned and a run beside the question took no
agent steers. A peer's result or a coordinator's correction sat unseen until the user answered, and the agent could not
withdraw a question that message had settled. The user decided messages from other agents must reach the model and let
it work while the question stays open: the question is still pending, visible and answerable, never answered or
consented to by a peer.

## Decision

- **Signed agent traffic only.** "Another agent's message" means an inbox message dev3 recorded a sender `origin` for
  (`dev3 message` from a task or a registered external sender), the rule `steerAgentMessages` already used. Traffic with
  no sender (a Task Watch wake, a hand-off, a task's description) and the user's own Tab queue still wait for the
  answer. Task Watch (`sendMessageImmediately(…, null, null, { origin: "dev3" })`) records no sender, so its wakes stay
  behind the question with no extra flag.
- **Idle.** `HarnessConversations.drain` sends only those messages while a question waits (`fromAgents`), as one turn
  beside it: the existing carried question + aside note, with `from: "agent"` on the note. Its text says the message is
  another agent's, not the user's answer or consent, and that `withdraw_question` closes a question it made unnecessary.
- **Running.** `steerAgentMessages` no longer refuses a run beside the question (`TaskTurn.beside` is gone). The asking
  run itself still pulls agent steers out of pi's queue once it asks (`holdAgentSteers`), so none lands between the
  question and its answer; they go in the next turn beside it.
- **Unchanged.** A parked approval batch still holds every message. One run per conversation (the run lock), exactly
  once (claimed ids, run-start `inbox`, `steer` records). The card stays in Has Questions with no second alert
  (`carried`). The answer comes only from the card. There is no Continue button.

## Risks

- While a peer's turn runs, the card's answer controls are busy, as for the user's own message beside it: an answer
  clicked then is refused (the view reloads) and is given after that turn.
- A chatty peer can keep the agent busy beside the question; each message still goes once and nothing loops on its own.

## Alternatives considered

- **Every inbox message beside the question**: a Task Watch wake or a hand-off would start turns the user never asked for.
- **Queue the user's answer behind a running peer turn**: a second path to answering; deferred.
- **Keep the hold and rely on the user's aside**: the user's feedback was that the hold blocks other agents.
