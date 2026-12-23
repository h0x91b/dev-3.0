# A hibernation suggestion needs a live agent process

## Context

The tmux pane option `@dev3_agent` records that a pane was launched for an agent, and the native backend records the launch command. Both outlive the agent: after it exits, the pane hands over to an interactive shell that stays alive, marked and silent, so it looked like an idle agent.

## Decision

A task also has to have exactly one pane with a running agent process (`hasSoleLiveAgent`, over `liveAgentPaneIds`). The scheduler asks only for a task past the idle threshold, and the final guard inside the lifecycle actor asks again. The lookup follows dev3's nested launch scripts (`cmd`, `original-cmd`), so an agent behind them counts. So does the same agent started again by hand in the bare shell left under the innermost launch script, but that shell alone never proves an exit, and the restarted agent counts as alive without getting an identity: its conversation may be a new one, so messages are never bound to the recorded one. An unknown or failed answer means no suggestion, but keeps the idle clock, so one failed `ps` does not cost a new observation window.

## Risks

Windows cannot verify agent processes: a sole first native pane is trusted as before, so a leftover shell can still be suggested there. A negative answer for an already pending task withdraws its suggestion; it returns on a later check with a new countdown.

## Alternatives considered

Using `task.agentExitedAt` alone was rejected: it lags by up to 60 seconds and covers only the main agent.
