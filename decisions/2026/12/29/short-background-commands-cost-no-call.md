# A short background command ends in its own call, and ends close together wake the agent once

## Context
`bash` with `background: true` answered at once with a handle, so even a 3-second test cost a call that said "it is running" and another that read the result. In five benchmark runs all 19 background test runs ended within 10 s. The user decided to wait 10 seconds first, and to hand ends that come close together over as one stack.

## Decision
- **Hold.** A background call is an ordinary `run` of the command desk with a limit of 10 s instead of 2 minutes. One that ends earlier returns its output and exit code and is on no record; the rest move by the same `detach`, so it is one process, one time limit from its real start, and an end at the border is told once. Parallel calls wait side by side.
- **A service is held for 1.5 s**: it never ends, and only one that dies at once is worth catching.
- **The user's words end the hold at once**, sooner than a foreground call's 10 s: this command was meant for the background. Another agent's message does not.
- **Stop, Abort and a dev3 that dies end a held command**, as they do a foreground one: the agent knows no handle of it yet. A restart a person asked for does not wait for it past the hold, since it may never end.
- **What it leaves running goes with it** (`own`), also when it ends in its call. A foreground command's leftovers stay, as ever.
- **Held commands count in the limit of 8.**
- **Collecting** (`end-collector.ts`): with the agent idle and other finite work of the chat still running, an end opens a window of 10 s, and all ends in it go as one turn. Later ends do not extend it. Nothing else running, or a turn at work: sent at once, as a running turn takes a result at its next step without a call of its own.
- **Only the waking waits.** Each end is in the ledger as it happens, so a restart in the window loses none, and any turn that starts takes them along. The size cap of one message (100,000 characters) is the inbox's; the rest goes at the next step.
- **Subagent results share the window**: it is the same delivery.

## Measured
A replay of 343 recorded chats (51,015 model calls, up to 2026-12-29) counts a call as gone when it used no tool and only waited for results that would now be there.

| | Calls gone | Waiting it costs |
|---|---|---|
| Hold of 10 s | 21 | at most 452 min of turns standing still |
| Window of 10 s, commands only | 4 | 42 min |
| Window of 10 s, with subagents | 54 | 86 min, over 538 waits |

The hold also spares a detour: 422 calls came between a held start and its notice, and nobody can tell from a transcript how many were filler. In the benchmark it removes 1 of the 7 waiting calls. The other 6 waited for a type check of 36 to 70 s that ran beside the tests.

## Risks
- Every long background command holds its step for 10 s.
- An idle agent hears of an end up to 10 s later while something else runs; 84 % of those waits meet no second end.

## Alternatives considered
- **A longer hold:** 60 s removes 3 of the 7 benchmark calls and 120 s all of them, but at 120 s turns would have stood still for 62 hours in the replay.
- **A window that each end extends:** needs a second limit, and delays the first result of a chain.
- **Collecting in a running turn too:** delays a result the agent could use, and saves a call only when the turn is just ending.
