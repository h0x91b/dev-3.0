# A resumed extra agent counts as idle for `dev3 agent exit`

## Context
`decisions/2026/11/27/extra-agent-exit-after-turn-end.md` closes another agent at once only when its last turn report (in memory, `lastTurn`) is a Stop. A pane restored by `dev3 agent resume` comes up at its input with no prompt, so it never reports a turn: an exit of it waited the full 5-minute deadline while the CLI claimed "after its current turn ends", and users killed the panes by hand believing the exit was broken.

## Decision
`resume.ts` calls `notePaneStartedIdle` (`extra-agent-exit-state.ts`) for every resumed extra pane whose agent has turn hooks (`hooksSpec()` not null), recording a Stop unless the pane already reported something. A hookless agent never reports the prompt that would end that idle, so marking it would let an exit type into its running turns forever; it stays `unknown` and keeps the deadline. `scheduleExtraAgentExit` returns what the exit waits on (`now` / `turn-end` / `unknown`), and the CLI prints it with the deadline. `--now` (another agent only) hurries a new or already scheduled exit: an idle or unknown agent gets the quit command at once and its pane is closed after the usual quit wait. A mid-turn one (last report a prompt) still waits for its Stop: the approval dialog promises a close after the current turn, and an already scheduled exit is hurried without a new dialog, so cutting the turn would break what the user agreed to. `agent spawn` needs no mark: it always launches with a prompt, so the agent reports its own turn.

## Risks
An exit asked within seconds of a resume can type the quit command into an agent still booting; if it is lost, the pane is closed after the 30 s quit wait anyway. A pane whose agent outlived an app restart still has no turn report and still says `unknown`; `--now` is the way out there.

## Alternatives considered
Reading Claude's native session registry (`claude-session-watch.ts`) needs the account's config dir, which only the hook knows, and covers one harness. A shorter deadline for unknown panes would hard-close busy agents that simply never reported. A `forced` hard close of a mid-turn agent under `--now` was dropped in review: it needed its own dialog copy and a second approval for an already scheduled exit, for a case the deadline already bounds.
