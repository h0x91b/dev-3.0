# Other agents' messages steer a running harness turn

Superseded in part on 2026-12-26 by `decisions/2026/12/26/everything-but-tab-steers.md`: a message without a recorded sender steers as well.

Superseded in part on 2026-12-26 by `decisions/2026/12/26/user-reviews-steer-a-running-turn.md`: the user's reviews, which arrived as traffic without a sender, now steer as the user's own messages.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/own-reminders-steer-a-running-turn.md`: the agent's own reminders now have a recorded sender and steer too, and a steer pi never stored before a hard crash goes back to the queue.

Superseded in part on 2026-12-22 by `decisions/2026/12/22/ask-user-async-by-default.md`: a run that asked goes on, so it takes agent steers like any other run.

Superseded in part on 2026-12-21 by `decisions/2026/12/21/harness-agent-messages-beside-waiting-question.md`: a run beside a waiting question now takes agent steers (`TaskTurn.beside` is gone), and an idle task sends them beside the question instead of holding them for its answer.

## Context

A `dev3 message` to a harness task during a long run waited in the inbox until the run ended, then went out joined with
the user's Tab queue (Send together on) or one turn per message. Peers' results, a coordinator's correction, arrived
minutes late. The user wanted them to land like their own Enter: at the run's next step.

## Investigation

- The user's steer path (`harness-steer-and-queue.md`) already gives exactly-once delivery: a ledger `steer` record,
  `steer_delivered` by message identity, and `steersUndelivered` in `run-end` handing anything pi never took back.
- pi polls its steering queue after a tool batch even when the batch terminated the run (`agent-loop.js`, after
  `turn_end`). `ask_user` and a parked batch terminate: a steer still queued then is taken into the conversation right
  after the question, the next model turn is cut by the ask extension, and the message ends up between the question and
  the user's answer. Measured in the `agent-steer` contract scenario with the hold below disabled: the peer's message is
  consumed (`steersUndelivered` empty) after the question.

## Decision

- `HarnessConversations.steerAgentMessages` hands waiting inbox messages **with a recorded sender** (`origin`) to the
  running turn through the same `handSteer` the user's steer uses, in queue order. It runs on `enqueue`, at
  `onStarted` (messages that arrived while the turn started), after each agent steer's `steer_delivered`, and when a
  provider retry's backoff ends (`auto_retry_end`; no steer goes during the backoff). Traffic
  without a sender (a task's description, a hand-off) and `hold` messages keep the old after-the-run path; idle delivery,
  the Tab queue and Send together are untouched.
- At most 100k characters of agent steers wait for pi at once (the traffic bound a joined turn has); the next goes when
  pi took the ones before. A message past the model's window is left for the drain, which drops it with its reason.
- Agent steers carry `from: "agent"` to the worker. Once the turn asks the user or parks a batch, `turn.ts`
  (`holdAgentSteers`) pulls them out of pi's queue and refuses new ones, so they come back undelivered and wait behind
  the question or decision (`waitsFor`), never answering it. A run the user sent beside a waiting question
  (`decisions/2026/12/21/harness-message-beside-waiting-question.md`) takes none either (`TaskTurn.beside`): the
  question still waits, so peers' messages wait for its answer and steer the answer's own run.
- The tray shows them as `agent` rows with `steering: true`: sender and subject, "Lands after the current step", not
  movable, editable or recallable; `recallSteer` refuses them. The tray header counts, hints and acts only on what
  still waits (`HarnessQueueTray`): steers show apart as "N steering", and a tray of steers alone is titled "Steering". The stored transcript keeps their sender card
  (`steerTurn` in `user-parts.ts` splits by the recorded origin). The ledger format is unchanged.

## Risks

- An agent steer and the user's steers land in one step together; their order is arrival order, not the tray's.
- A hard dev3 crash mid-run can lose a steer when the stored history leaves a doubt (at most once).

## Alternatives considered

- **Steer every inbox message** (descriptions, hand-offs): a description arriving mid-run would read as a correction;
  only peer traffic was asked for.
- **Drain agent messages as a new turn as soon as the run ends**: still waits for the whole run.
- **Let pi deliver after `ask_user` and rely on the answer coming later**: the message would sit where the answer belongs.
