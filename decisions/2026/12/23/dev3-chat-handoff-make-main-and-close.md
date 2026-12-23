# Make main and close source on a dev3 Agent handoff

## Context
"+ Agent" offered "make main" and "close after the handoff" only for terminal agents. Ticked before picking dev3 Agent, both were silently dropped. A dev3 chat's role is `primaryChatId`, not the pane's `main` flag, and it can only take over once its summary exists.

## Decision
- "Make main" stores the existing `promoteOnHandoff` mark; `finishHandoff` promotes and then calls `closeHandoffSource`. A failed, cancelled or interrupted summary does neither.
- The exit target is held in memory only. A restart drops the summary run, so a stored target would later close an agent whose work was never handed over.
- A former main agent (a chat is primary, the pane is `mainPaneEntry`) quits but keeps its pane: the last pane ends the terminal session. `runExit` types the quit command and falls back to `stopFormerPrimary`, which signals only the verified process.
- "Still main" means no chat is primary, both when the exit is scheduled and right before it runs.
- A newer choice of terminal main agent clears the pending marks.

## Risks
A dev3 restart during the summary leaves the source running and the role where it was; the user repeats the choice by hand. A source that never reports a turn end is stopped at the 5-minute exit deadline.

## Alternatives considered
Persisting the exit target (rejected above). Closing the pane as for an extra agent: dev3 refuses that for the former main agent, and doing it could end the session.
