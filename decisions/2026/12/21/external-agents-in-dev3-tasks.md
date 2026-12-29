# Terminal agents that join a dev3 task

> Extended on 2026-12-25 by `decisions/2026/12/25/user-terminal-in-dev3-tasks.md`: the user can open a shell of their own there too. A shell left behind by the last agent really keeps its tab since then; before, the tab disappeared while the shell ran on.
>
> Superseded in part on 2026-12-23 by `decisions/2026/12/23/one-tab-row-for-chats-and-terminals.md`: the single Terminal tab is now the session's window tabs, in the same row as the conversation.

## Context

A dev3 Agent task (`agentId: builtin-dev3`) runs in dev3's own harness and never had a terminal, so `+ Agent` and `dev3 agent spawn` refused it. Users want Claude or Codex beside it without giving up the native conversation, its status or its card. A coordinator that migrated to a dev3 chat already has the reverse shape (a primary chat over an optional terminal, `fix-migrated-terminal-optional`), and this reuses that seam.

## Decision

- The joining agent opens the task's tmux session on demand (`openAgentTerminalSession` in `src/bun/rpc-handlers/tmux-pty/dev3-terminal.ts`) as its first pane, registered `main: false`. `agentId`, `configId` and `primaryChatId` are never written, so nothing can promote it (`spawnAgentInTask` in `agent-spawn.ts`). Joins are serialized per task (`withDev3TerminalLock`) so two approvals cannot open two sessions.
- Since 2026-12-29 a task whose dev3 chat became primary does the same once its old terminal has ended, on tmux and on the native backend. The ended agents are parked for Resume before the new one starts: a new terminal hands their pane ids out again, and its first hook would rewrite their conversation id. On native the new agent is stored first with `main: true`, because that record names the first pane; so Resume there brings back the newest agent and the older ones only stay saved.
- `terminalIsSecondary(task)` (`src/bun/harness-sender.ts`) is true for a dev3 task: hook status moves, bell auto-status, exit probes, keep-alive revival and parking all ignore its terminal agents, exactly as for a primary chat.
- Routing: the task's own address (`kind: agent`) stays dev3's inbox; a pane handle reaches the terminal agent only while one is registered.
- Coordinator authority on a dev3 task needs positive proof, never the absence of a pane. dev3's own harness turn gets `DEV3_AGENT_PROOF`, an HMAC over the task id under the host's per-process `senderKey` (`dev3AgentProofEnv` in `harness-sender.ts`, injected by `harnessTurnContext`). The CLI forwards it as `sourceDev3Proof` only from its own task (`senderAgentParams`); the host verifies it (`provenDev3Agent`) for `primarySender` and stamps `dev3Agent: true` on the message source, which is the only thing `speaksForTask` accepts for a dev3 task. Terminal agents' sessions get only `DEV3_TASK_ID` and `DEV3_WORKTREE_ROOT`.
- When the session ends (last agent exits, hibernate, reboot), `forgetEndedDev3Terminal` clears `sessionState.panes` and nothing else; `getPtyUrl` answers `{ ended: true }` and the renderer drops the Terminal tab (`useDev3TaskTerminal`).
- `dev3 pane` commands work on a dev3 task only while terminal agents joined it (`pane-commands.ts`), so they can be listed and addressed by handle; the task's dock stays in dev3 mode on both tabs.
- Takeover shapes are refused for v1: handoff, `--from`, `--as-main`, `--close-source`, `--window`.
- tmux only. The native backend and Windows refuse with a plain message and the UI hides `+ Agent`.

## Risks

- An agent that fails at start falls back to a shell, like any extra agent: the Terminal tab shows the exit code instead of vanishing, and stays until that shell exits.
- A shell the user starts in that session outlives the last agent and keeps the Terminal tab offered until it exits; we never kill it automatically.
- The bell guard now also skips mixed tasks with a primary chat, which matches the intent of `terminalIsSecondary` but changes their behaviour.
- A `dev3` command the user types in a shell inside a dev3 coordinator's worktree no longer carries coordinator authority (no proof); the user runs it outside any task, where the caller is the user. Terminal coordinators are unchanged.
- The proof is per host process: an app restart invalidates a turn still running, which then fails closed until its next turn. Like `DEV3_CHAT_PROOF`, it protects against other agents' environments, not against a same-user process reading another's environment or memory.
- `dev3Agent` is a new optional field on stored message sources; an older version ignores it, and its scheduler only ever strips a stored `role`, never adds one. An older host answering CLI calls still trusts any caller of a dev3 coordinator task, as `main` did before this change.

## Alternatives considered

- Switching the task to the terminal agent as primary: rejected, the brief forbids an implicit primary switch and it would lose the dev3 conversation's card semantics.
- A dock panel instead of a tab: rejected by the UX review, the agent tab strip beside the conversation already exists for mixed tasks.
- Trusting a caller that reports no pane as dev3's own agent: rejected after review, a terminal agent can unset its pane variables. Reusing `DEV3_CHAT_PROOF` was rejected too: a dev3 task's own conversation has no chat id, and a distinct label keeps the two proofs from being swapped.
- Native-backend support: deferred; the native backend has no session to split and needs its own lifecycle.
