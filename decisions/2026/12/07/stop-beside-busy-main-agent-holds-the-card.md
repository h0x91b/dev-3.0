# A Stop beside a busy main agent holds the card

## Context
`task.claudeTurnEnded` sent every pane's Stop through `claudeApprovals.stopParent`, which moves an in-progress card to the Stop target. A spawned extra pane ending its turn therefore moved the card to review-by-user / review-by-ai while the main agent kept working; reproduced live on v1.66.0 (log: `status: review-by-user` 3 s after the extra pane's prompt, main agent mid-turn). Paneless Stops (`claude --bg`, PR 2514) widen the same gap.

## Decision
`mainAgentBusyBeside` (`src/bun/cli-socket/agent-commands.ts`) treats the main pane (`mainPaneEntry`) as mid-turn when its last turn report is a prompt (`paneTurnOpen`, the `dev3 agent exit` turn ledger) **and** its observed Claude session is not idle (`claudeSessionWatches.isIdle`). Such a Stop from any other pane goes to `claudeApprovals.stopBesideBusyMain`: it clears only the stopping session's own approval wait and never picks a review lane. The main agent's own Stop then moves the card as before; this includes an extra agent's Stop on a question (`user-questions`), which is held too — the main agent's Stop picks the lane. A paneless Stop passes `null` as its pane and hits the same guard. `agent.exited` drops the exited pane's open turn (`forgetPaneTurn`), so a main agent that quits mid-turn without a Stop while its pane lives on as a shell stops holding.

## Risks
A main agent that dies mid-turn with no launch-wrapper exit report (the wrapper itself killed) keeps its turn open, so other Stops stay held until the pane exits or the main agent's next turn ends; the ledger is in memory, so an app restart also clears it. An extra agent that stops on a question beside a busy main raises no Has Questions badge until the main agent stops. The idle check covers Escape (Claude sends no Stop), so an interrupted main agent does not pin the card in Agent is Working. A Codex main pane has no idle watch: interrupted without a Stop, it holds an extra pane's Stop until its next turn ends. (Since 2026-12-25 its `Interrupt` closes that turn: `decisions/2026/12/25/codex-escape-parks-the-card.md`.) Codex extra panes (`task.agentHook`) are guarded the same way since `decisions/2026/12/09/any-pane-waiting-holds-has-questions.md`.

## Alternatives considered
Only refusing review-by-ai for non-main Stops: still ends the run on review-by-user while work continues. Holding while ANY other pane is mid-turn: an extra agent that dies without a Stop would pin the card forever, and the brief scopes the rule to the main agent.
