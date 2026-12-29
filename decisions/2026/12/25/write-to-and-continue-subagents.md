# An agent writes to its subagents through the `subagent` tool, and a finished one goes on in its own session

## Context
A subagent of dev3 Agent was started and then out of reach until its result: a changed fact, a dropped goal or a follow-up question all meant a new one that knew nothing.

## Decision
- **One tool.** `subagent` takes `to` (a handle) and `stop`. With `to`, `task` is the message, or the reason for the stop. `role` left the schema's `required`; the tool's own error asks for it.
- **At work:** the message is steered in with `from: "agent"`, so it waits behind an open or parked permission question and never answers one. **Not begun:** it joins the first prompt, also on disk while a restart holds the child.
- **Ended:** the child gets one more run (`SubagentDesk.nextRun`): a new `subagent-started` record with a new id, the same `handle` and `sessionId`, and `run: 2`. Everything keyed by id (limits, leases, "told once", spend, crash, Restart) works as for a new child. Its answer file and the opening of its result carry the run number, since the session id and handle repeat.
- **It keeps its route.** `routes.check` refuses in words when the account no longer works. It never asks the user and never moves to another account, unlike a new child.
- **A route paid by key is found anew** (2026-12-29): "Pay this time" is for one run, so `nextRun` puts such a child back in `setup` and `prepare` asks as it does for a Restart, also for a message that came as the child finished. "Always pay" starts at once, and a subscription that can do it by then takes over. Stopped or cancelled while it waits, the run has no route of its own, so the next message or Restart goes by the last run that had one.
- **A message and the end.** The worker reports `steer_delivered` for a child too. When a child ends settled with unread messages, `finish` records the end (`goesOn`) and starts one run with all of them in the same synchronous step. After a stop, an error or a deadline nothing starts: the result says how many it never read.
- **Per run:** `turn.ts` subtracts what the session had spent before, and takes the answer only from replies since the run began. A child cut short reports its last words, not its last (empty) reply.

## Risks
- A child started before an edited message and continued after it keeps, in its session, what it was told on the dropped branch.
- An older dev3 that adopts a held run 2 refuses it ("session already exists") and says so to the agent.
- A continued session grows; pi compacts it at the account's hard limit like any other.

## Alternatives considered
- **A second tool:** clearer, but its name, description and schema are paid for on every call of every chat.
- **The same id for every run:** each "first record wins" rule in the ledger would need a run number.
- **Finishing the run in place when a message is late:** the first answer would be lost or held back.
- **A status call:** polling costs calls; the panel shows progress to the user.
