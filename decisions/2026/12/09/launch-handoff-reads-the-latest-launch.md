# The launch handoff reads the task's latest launch; a resume with no account routes through Auto

## Context

A coordinator reopened a task whose card had lost its account. The resume fell to the account registry's hidden `activeId`, a metered API login the user had selected once and then hidden behind "Auto". The agent wrapper refused that config dir and exited 2 within a second. `deliverLaunchHandoff` then typed the peer-launch note into the bare shell, and the launching agent was told the launch succeeded.

## Investigation

- A Claude resume has no pre-assigned session id of its own, so `launchTaskPty` registers it under a random launch id. `agentSessionRecord(task, conversationId)` found nothing, and the handoff took the "old CLI without receipts" branch, which types at once. The latest launch record already carried `exitedAt`.
- `routesAccount = !resume` kept every resume out of Auto. Choosing Auto in settings sets a flag and leaves `activeId` as it was, so `resolveAccountIdOverride` still returned the hidden login.
- Subscription account dirs symlink `projects` to `~/.claude/projects`, so any of them can resume a conversation another one started. Codex keeps conversations inside the account home.

## Decision

- `src/bun/agent-launch-handoff.ts`: when the pane's session has no record, the handoff binds to the task's latest launch (`latestAgentLaunchId`). Exited → abandon. Replaced by a newer launch → abandon. A SessionStart keyed by the conversation id → type into its pane. Still alive `LAUNCH_SETTLE_MS` (5 s) after launch → type. No launch record at all keeps the old behaviour.
- Every abandon goes through `abandon()`: the toast as before, plus a dev3 message to the launching task (`Launch of seq:N failed`) naming the exit code, the replacement or the never-ready timeout.
- `src/bun/rpc-handlers/tmux-pty/task-launch.ts` / `src/bun/agents.ts`: a Claude resume (or other non-routed relaunch) with no account and Auto on routes through Auto like a fresh launch and pins the pick on the pane and the task. Codex and OMP resumes are never routed. Auto off keeps the visible default.

## Risks

- A new launch that registered nothing (old shared CLI) while an earlier exited launch is still in memory makes the handoff abandon a live agent. The note is lost, never typed into a shell; it clears on app restart.
- The 5 s settle is a guess for agents without a start receipt: an agent that dies later than that still gets the note typed into its shell.
- Routing a resume reserves Auto budget for a conversation that may be long; the router's estimate is the same as for a fresh launch.

## Alternatives considered

- **Find the account by where the transcript lives.** Impossible for subscription accounts: they share one `projects` folder.
- **Refuse to resume without a saved account.** Safe, but strands every task saved before accounts were pinned.
- **Gate every dev3-typed message on readiness.** That is #1792, reverted by #1794.
