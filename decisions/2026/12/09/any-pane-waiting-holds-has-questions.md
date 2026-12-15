# A wait in any pane holds the card in Has Questions

## Context
Each harness keeps its own approval state: Claude in `claudeApprovals` (`src/bun/claude-approval-state.ts`), Codex in `approval-resume-status` plus the ledger's question entries, agy in `agy-session-state`. Each status path consulted only its own. On a Claude-main + Codex-extra task (databricks seq:320, 2026-12-09) the Claude pane's permission prompt moved the card to Has Questions at 12:12:30, the Codex pane's next PostToolUse moved it back to Agent is Working three seconds later, and the Codex Stop moved it to Your Review; the Claude prompt sat unanswered for 18 minutes.

## Decision
`agentPromptLedger` already records every harness's open prompts per session, so it is the cross-harness source. `waitingBeside(taskId, ownKeys)` answers "does a conversation other than the reporting one still wait": an open prompt or a queued Codex question. agy prompts are skipped there and read from `agyPendingSessionsOf` instead, because a dead agy pane never closes its ledger entry and agy's own registry expires it. `heldForOtherPane` (`src/bun/cli-socket/held-for-other-pane.ts`) drops any hook move out of `user-questions` while that holds. It is applied in `applyClaudeHookStatus` (Claude tool and prompt hooks), `task.claudeTurnEnded` and `task.agentHook` (Codex, Copilot, omp, pi, agy). A held Codex event still forgets its own remembered resume lane. `task.agentHook` also gains the busy-main Stop guard from `decisions/2026/12/07/stop-beside-busy-main-agent-holds-the-card.md` for extra panes with a pane id.

## Risks
It only holds and never parks: a card already somewhere other than Has Questions is not pulled back. A Claude prompt dismissed with Esc or "No" fires no hook, so its ledger entry stays until that session's next prompt. Until then other panes cannot move the card out of Has Questions; that pane really is idle at its input waiting for the user. A queued Codex async question has no pane menu to close, so `agent.exited` drops it explicitly (`forgetPaneQuestions`); a pane killed with no exit report still keeps its questions until the task ends. The ledger is in memory, so a restart forgets every wait.

## Alternatives considered
Teaching each harness store about the others: the stores would multiply, and every new harness would have to be wired into every other one. Converting any non-question target to Has Questions while a pane waits: a stale entry would then re-park a card the user had already moved on.
