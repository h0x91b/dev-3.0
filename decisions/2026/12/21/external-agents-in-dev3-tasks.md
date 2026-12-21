# Terminal agents that join a dev3 task

## Context

A dev3 Agent task (`agentId: builtin-dev3`) runs in dev3's own harness and never had a terminal, so `+ Agent` and `dev3 agent spawn` refused it. Users want Claude or Codex beside it without giving up the native conversation, its status or its card. A coordinator that migrated to a dev3 chat already has the reverse shape (a primary chat over an optional terminal, `fix-migrated-terminal-optional`), and this reuses that seam.

## Decision

- The joining agent opens the task's tmux session on demand (`openDev3TerminalSession` in `src/bun/rpc-handlers/tmux-pty/dev3-terminal.ts`) as its first pane, registered `main: false`. `agentId`, `configId` and `primaryChatId` are never written, so nothing can promote it (`spawnAgentInTask` in `agent-spawn.ts`). Joins are serialized per task (`withDev3TerminalLock`) so two approvals cannot open two sessions.
- `terminalIsSecondary(task)` (`src/bun/harness-sender.ts`) is true for a dev3 task: hook status moves, bell auto-status, exit probes, keep-alive revival and parking all ignore its terminal agents, exactly as for a primary chat.
- Routing: the task's own address (`kind: agent`) stays dev3's inbox; a pane handle reaches the terminal agent only while one is registered. A proven terminal agent never speaks for a dev3 task (`speaksForTask`, `primarySender`), so it inherits no coordinator authority.
- When the session ends (last agent exits, hibernate, reboot), `forgetEndedDev3Terminal` clears `sessionState.panes` and nothing else; `getPtyUrl` answers `{ ended: true }` and the renderer drops the Terminal tab (`useDev3TaskTerminal`).
- `dev3 pane` commands work on a dev3 task only while terminal agents joined it (`pane-commands.ts`), so they can be listed and addressed by handle; the task's dock stays in dev3 mode on both tabs.
- Takeover shapes are refused for v1: handoff, `--from`, `--as-main`, `--close-source`, `--window`.
- tmux only. The native backend and Windows refuse with a plain message and the UI hides `+ Agent`.

## Risks

- An agent that fails at start falls back to a shell, like any extra agent: the Terminal tab shows the exit code instead of vanishing, and stays until that shell exits.
- A shell the user starts in that session outlives the last agent and keeps the Terminal tab offered until it exits; we never kill it automatically.
- The bell guard now also skips mixed tasks with a primary chat, which matches the intent of `terminalIsSecondary` but changes their behaviour.
- Coordinator authority fails closed: once terminal agents joined, any caller that names a pane is denied (`primarySender`), because dev3's own agent runs in no pane. A terminal agent that strips its pane variable could still pass as dev3's own agent; no stronger proof exists for a native dev3 agent today.

## Alternatives considered

- Switching the task to the terminal agent as primary: rejected, the brief forbids an implicit primary switch and it would lose the dev3 conversation's card semantics.
- A dock panel instead of a tab: rejected by the UX review, the agent tab strip beside the conversation already exists for mixed tasks.
- Native-backend support: deferred; the native backend has no session to split and needs its own lifecycle.
