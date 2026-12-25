# Esc in Codex parks the card in Has Questions

## Context

Esc in a Codex session fires `Interrupt` and no `Stop`. dev3 heard it and moved nothing, so the card stayed in Agent is Working. After Esc in Claude the card goes to Has Questions (`decisions/2026/10/25/claude-native-idle-after-interruption.md`).

## Decision

`codexTurnInterrupted` (`src/bun/cli-socket/agent-commands.ts`) does for Codex what `claudeReturnedToInput` does for Claude: a working or AI-review card goes to Has Questions, without a badge, unless another pane is still in its turn. It also closes the pane's turn, so an interrupted main agent no longer holds back the Stop of an extra pane.

The hook has two sources. Codex caps `Interrupt` at 3 seconds, and on a loaded machine our hook missed that limit in a live run. The rollout's `turn_aborted` therefore does the same. A turn with the reason `replaced`, or one that a newer prompt has already followed, moves nothing.

Esc on a blocking Codex question used to file the card for review. It now stays in Has Questions, as in Claude.

## Risks

- A subagent that still works after its parent's Esc does not bring the card back to Agent is Working. The user's own next step is what the card waits for, and Claude behaves the same.
- Esc followed at once by a new prompt can show Has Questions for a moment.
- On a machine so loaded that both the prompt hook and `Interrupt` are cut off, dev3 never hears of the turn, and the card stays. Seen once in a live run at a load average of 75.

## Alternatives considered

- Your Review: it claims a finished turn, and Claude's decision rejected it for that reason.
- Only the hook: a missed 3-second limit would leave the card stuck as before.
- The same for Cursor's `Interrupt`: not asked for, and Cursor parks its own card.
