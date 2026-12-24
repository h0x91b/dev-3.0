# Make main and close source on a dev3 Agent handoff

## Context
"+ Agent" offered "make main" and "close after the handoff" only for terminal agents. Ticked before picking dev3 Agent, both were silently dropped. A dev3 chat's role is `primaryChatId`, not the pane's `main` flag, and it can only take over once its summary exists.

## Decision
One rule decides every race: the newest choice of main agent wins, and an agent that is main now is never closed.

- "Make main" stores the `promoteOnHandoff` mark; `migrate: true` on it marks Migrate to dev3 itself, the only case that reads as a migration.
- `finishHandoff` settles the summary and promotes in one store update, then calls `closeHandoffSource`. A failed, cancelled or interrupted summary does neither.
- A requested close that is declined or fails is announced with a toast: unlike the terminal path, nobody is waiting on the dialog for the answer.
- A newer choice drops the pending marks in the same update that records it: a later "make main" chat, Make primary on a chat, a new main pane, or a successful return of the role to the terminal. A refused return keeps them.
- The exit target is held in memory only. A restart drops the summary run, so a stored target would later close an agent whose work was never handed over.
- "Still main" means no chat is primary and the pane is `mainPaneEntry`, both when the exit is scheduled and right before it runs.
- The running exit first reads the task under the tasks-file lock, so a role change still being saved is seen. A later one is refused, because `setMainAgentPane` re-checks the pending exit under the same lock.
- A former main agent (a chat is primary, the pane is `mainPaneEntry`) quits but dev3 does not close its pane: the last pane ends the terminal session. `runExit` types the quit command and falls back to `stopFormerPrimary`, which signals only the verified process.
- A scheduled exit types nothing while the pane shows a prompt, even after a Stop; the prompt closing starts it, under the same deadline. The check runs inside the delivery (`mayType`), before every stage: separate deliveries would let a queued message land between the quit command and its Enter. A message being typed holds the exit too, because Ctrl-C between its paste and its Enter would lose it; the exit claims the pane while it types, so messages wait for it in turn.
- With a chat primary, closing the terminal's main pane hands no role on, for a terminal successor too.
- With no running source agent the dialog offers no close.

## Risks
A dev3 restart during the summary leaves the source running and the role where it was; the user repeats the choice by hand. A source that never reports a turn end is stopped at the 5-minute exit deadline. An extra agent promoted by hand runs without a shell behind it, so its pane goes with it when it quits.

## Alternatives considered
Persisting the exit target (rejected above). Closing the pane as for an extra agent: dev3 refuses that for the former main agent, and doing it could end the session.
