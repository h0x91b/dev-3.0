# A turn that got more messages before the model's first word goes on after a crash

Extends `decisions/2026/12/27/quit-turns-go-on.md`.

## Context

On 2026-12-28 a packaged Canary was killed (kill -9) at random moments with a stand-in provider. After about a third of the kills that hit a turn with an inline discussion reply, the chat stood still ("review") and the agent never read the reply, not even with the user's next message. Plain steers, queued messages and answers to a question always went on.

## Investigation

Two gaps, both about a message steered into the run:

- `returnLostSteers` gave back only ordinary messages. A notice (discussion, result) that pi had not stored stayed "taken", so `recoveryFor` found a steer the session does not hold and gave up on the whole turn.
- When pi had stored the steer but the model had not said a word, there was no `continuation-point` yet, and the plain retry refuses a run with steers.

## Decision

- `returnLostSteers` returns notices too, and a discussion message counts as read only by a run it was not returned from. `outstandingNotices` then sends it again. An answer to a question and a subagent's result keep their own second path; both read the same record, so nothing goes twice.
- With all messages stored and no reply, `recoveryFor` makes the point itself, from the session file and the run's checkpoint. Everything after that is the ordinary crash continuation with its checks.

## Risks

- A message pi stored in the instant after the scan would be read twice. The process is dead by then, so nobody writes.

## Alternatives considered

- **Note a point at the first message, in the worker:** one more ledger write per turn, for what the session file already says.
- **A Retry on the thread only:** it was there, and the rest of the turn still waited for the user.
