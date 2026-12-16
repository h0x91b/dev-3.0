# A lone agent left by a closed main pane becomes the main

## Context
Issue h0x91b/dev-3.0#2602: the user adds a `+ Agent` pane, resumes the task's conversation there and closes the first pane. Pane-exit reconciliation dropped the main entry and left one entry with `main: false`, so `resolveMainAgentTarget` refused every task-addressed message ("the task's main agent is not running"). With the agent started through a wrapper script that does not `exec`, `dev3 pane list` also offered no `--agent` handle, so the task could not be messaged at all.

## Investigation
Reproduced on a scoped board with a stand-in wrapper (`bash <wrapper>` → `python3 agent`): both the handle-less panes and the refusal appeared exactly as reported. The pane's process tree is `launch script → bash <wrapper> → agent`, and `agentInPane` only took a non-shell DIRECT child of the launch script.

## Decision
`withSoleAgentAsMain` (`src/shared/main-pane-entry.ts`): when no entry is the main and exactly one running agent entry with a pane id remains (not parked, not a hunter, not the AI Review agent), it gets `main: true` and moves to index 0, where resume looks. `handlePaneExited` applies it on every reconcile, so a task already stuck heals on its next pane exit; `spawnAgentInTask` applies it before appending a new extra, so the survivor is flagged before a second agent makes the choice ambiguous. Two or more survivors still promote nobody. A `dev3 agent exit` still pending for an agent that was promoted meanwhile is dropped with a note (`exitBindingRefusal`). In `src/bun/scheduled-message-author.ts`, `launchedAgentPid` looks through a shell child of the launch script only when that shell runs the pane's recorded `agentCmd` as a script (`runsLaunched`), then takes the first non-shell process below it; the same matcher serves an agent started again by hand in the leftover shell, where a wrapper that has not started its agent yet reads as `unknown`, never `exited`, so the keep-alive watchdog leaves it alone.

## Risks
A promoted agent is the main for every rule: `dev3 agent exit` refuses it, its Stop moves the card, and the keep-alive watchdog follows it. A wrapper that runs some other program before the agent (a keychain lookup) is briefly taken for the agent; a message bound to that process is later refused as moved, not misdelivered. A native `+ Agent` pane has no `sessionState` entry, so a native wrapper extra still has no handle. `spawnAgentInTask` still reads and then writes the pane list without the task lock: a survivor whose pane exits in that window is written back, now flagged main, until the next pane exit.

## Alternatives considered
A read-time fallback in `mainAgentPaneId` only: the next `+ Agent` would make the task deaf again, and roles, exit refusal and Stop handling would disagree with message routing. Looking through every shell child: a running setup script would be taken for the agent.
