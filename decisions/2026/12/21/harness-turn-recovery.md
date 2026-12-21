# Recovering an interrupted reply

## Context
An update can exit between a follow-up and its reply. The original muted warning offered no way to recover and could outlive the affected conversation.

## Investigation
The host writes a start before the worker sees the prompt. The next lock owner closes unmatched starts, so this record alone cannot distinguish an update from a suspended host or prove what the agent did.

## Decision
Use the newest start of this conversation and its own end in `harness/ledger.ts`. In `harness/lock.ts` keep a readable lock while the process lives, including after sleep. Only an unreadable lock falls back to the heartbeat deadline.

## Risks
A stuck process or reused PID can delay recovery until that process exits. Taking the lock from a sleeping host could allow two workers to write or execute the same tool.

## Alternatives considered
A renderer timer would run independently in every window. Retrying from the displayed message would lose clipped text, pastes and image bytes.
