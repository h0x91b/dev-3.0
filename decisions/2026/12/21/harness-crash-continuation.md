# Continue interrupted work with a message, not a replay

Superseded in part on 2026-12-27 by `decisions/2026/12/27/quit-turns-go-on.md`: a run that already went on goes on again after a quit, and up to three times after a crash of dev3.

Superseded in part on 2026-12-26 by `decisions/2026/12/26/resume-after-a-harness-crash.md`: a worker lost in a running dev3 continues too.

## Context

A dead host can leave a direct request half finished. A missing tool result does not tell us whether the action ran.

## Investigation

In pi 1.7 the subscriber sees `message_end` before persistence. The call is on disk at `tool_execution_start`, results at `turn_end`. When a new message follows an orphaned call, pi supplies “No result provided” on the wire.

## Decision

`harness/turn.ts` checkpoints streaming, tool starts and batch ends, revoking the point before a live confirmation. Boot claims the run under `run-turn.ts`'s lock using recent activity, not the age of the prompt. `continuation.ts` verifies the directory, session stamp, leaf and original user entry before dev3 sends one English custom message asking the agent to check what happened and continue.

## Risks

The agent can misjudge an external effect and request another operation. Ordinary approval rules still apply, and a second crash requires manual review.

## Alternatives considered

Pausing on every missing result would strand the agent even when it can verify the outcome. Matching arguments cannot identify equivalent actions and can block legitimate repeat checks, so recovery neither replays nor filters tool calls.
