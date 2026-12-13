# Status hooks keep the custom column a card sits in

## Context

An agent that ran `dev3 task move --status <custom-column-id>` saw the card jump back to Your Review when its turn ended. Every status-hook handler passed a bare `newStatus` to `moveTask`, which always wrote `customColumnId: null`, and each one also moved a card whose status already matched when it sat in a custom column (`|| task.customColumnId != null`). Reproduced on an isolated QA board with a real Claude turn: the PostToolUse of the move call itself cleared the column, and Stop then landed the card in Your Review.

## Decision

`hookMoveKeepsCustomColumn(event, target)` in `src/shared/agent-hooks.ts` decides it for every hook path (`applyClaudeHookStatus`, `task.claudeTurnEnded`, the Claude background expiry, `task.agentHook`, `harness-turn-status.ts`). A move to `in-progress` or `review-by-user` that does not start a turn keeps the column: `moveTask({ keepCustomColumn: true })` sends a status-only target, which the machine persists as `statusOnly`. A turn start (`UserPromptSubmit`, `SessionStart`, the built-in harness `started`), a wait on the user (`user-questions`) and `review-by-ai` still clear it. agy reports every `PreInvocation` as `UserPromptSubmit`; its name says it fires per model invocation, not per user prompt, and no agy was at hand to check. So in `task.agentHook` an agy prompt counts as a turn start only when its pane's last recorded turn event was a Stop (`paneTurnOpen`); with no pane to ask, it keeps the column. `moveTransition` no longer launches a column agent when the card stays in the same custom column, so a status change inside a column with an agent does not spawn it again.

## Risks

On a project with Automatic AI Review on, the primary Stop target is `review-by-ai`, so the agent-chosen column is still dropped at every turn end there: the reviewer launches only from the built-in column. A card can now sit in a custom column while its status is `review-by-user` after a turn: that combination already existed for a card dragged there, so no new UI state. The manual-protocol agents (Gemini, OpenCode, and Cursor's own end-of-turn move) still clear the column when they run their required `task move --status review-by-user|user-questions`; that is an explicit agent move, not a hook. A Cursor PreToolUse delivered through the imported Claude hooks still uses `task.move` and clears the column.

## Alternatives considered

- **Every hook keeps the column, turn starts included**: a card the user parked in a custom column would never come back to Agent is Working while its agent works again.
- **Remember which column the agent chose in this turn** and keep only that one: needs per-task turn state across hooks and restarts for no visible difference; the turn-start rule already scopes the column to the turn it was set in.
- **Keep the column on `user-questions` too**: a question would hide outside Has Questions, the column that exists to surface it.
