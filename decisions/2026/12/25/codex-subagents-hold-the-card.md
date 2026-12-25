# A Codex subagent holds the card until it ends, however it ends

## Context

A Codex subagent can outlive its parent's turn. Its hooks carry the parent's `session_id`, and dev3 read them as the parent's own: the first one after the parent's `Stop` moved the card back to Agent is Working, and nothing ever moved it out again.

## Investigation

Measured on Codex 0.177.1 with a fake model endpoint and a disposable home:

- Every hook of a subagent has `agent_id`, and `transcript_path` is the subagent's own rollout. In `SubagentStop` alone `transcript_path` is the parent's rollout and `agent_transcript_path` the subagent's.
- `SubagentStart` came before the parent's `Stop` in every run. The subagent's own `UserPromptSubmit` sometimes came after it.
- A subagent that dies on an API error fires no `SubagentStop`. Its rollout still ends with `task_complete` and an `error`.
- Refusing a subagent's request in the terminal fires no `SubagentStop` either; its rollout ends with `turn_aborted`.

## Decision

Codex uses the owner rules Claude already had (`decisions/2026/11/18/track-claude-approval-owners.md`), so `ClaudeApprovalState` became `AgentApprovalState` (`src/bun/agent-approval-state.ts`). `applyCodexSubagentEvent` (`src/bun/cli-socket/codex-subagent-status.ts`) handles every event with an `agentId`, and `withCodexSubagents` adds the running subagents to what a parent's event does. A subagent's prompt no longer counts as the user's, nor as a new turn of the pane.

The end of a subagent comes from whichever is first: `SubagentStop`, the end of the turn in its rollout (`CodexTurnWatches.follow`), the end of the Codex session or process, or 10 minutes without a hook or a new rollout line. The limit is longer than Claude's 5 minutes because one poll of a background command can last 5 minutes and writes nothing meanwhile.

If dev3 restarted after the parent's `Stop`, it forgot that Stop. `SubagentStop` then reads the parent's rollout to see whether its last turn is over.

## Risks

- A subagent that works in silence for over 10 minutes shows the finished lane until its next event.
- The state is in memory. A subagent that ends while dev3 is down, or that dies without `SubagentStop` after a restart, still leaves the card in Agent is Working. Claude has the first gap too, and more: after a restart even a reported `SubagentStop` finds no remembered Stop.
- The rollout format is undocumented. If it changes, the hook and the time limit remain.

## Alternatives considered

- Only the `SubagentStop` hook: an API error would still leave the card stuck.
- Only the rollout: it works, but rests on an undocumented format alone, and without `SubagentStart` the card flickers to the finished lane.
- Ignoring subagent hooks after the parent's `Stop`: the card would say "finished" while work goes on, and a subagent's permission request would not show.
