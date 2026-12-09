# The launch handoff reads the task's latest launch; a resume with no account routes through Auto

## Context

A coordinator reopened a task whose card had lost its account. The resume fell to the account registry's hidden `activeId`, a metered API login the user had selected once and then hidden behind "Auto". The agent wrapper refused that config dir and exited 2 within a second. `deliverLaunchHandoff` then typed the peer-launch note into the bare shell, and the launching agent was told the launch succeeded.

## Investigation

- A Claude resume had no pre-assigned session id, so `launchTaskPty` registered it under a random launch id with no start receipts. `agentSessionRecord(task, conversationId)` found nothing, and the handoff took the "old CLI without receipts" branch, which types at once. The latest launch record already carried `exitedAt`.
- `claude --resume <C>` keeps writing under session id C: resumed transcripts contain only C after the resume, so its SessionStart hook reports C. The resume can therefore be tracked by C like a fresh launch.
- `routesAccount = !resume` kept every resume out of Auto. Choosing Auto in settings sets a flag and leaves `activeId` as it was, so `resolveAccountIdOverride` still returned the hidden login.
- Subscription account dirs symlink `projects` to `~/.claude/projects`, so any of them can resume a conversation another one started. Codex keeps conversations inside the account home.

## Decision

- `src/bun/rpc-handlers/tmux-pty/task-launch.ts`: a Claude resume with a known conversation id registers under that id with start receipts, on the same conditions as a fresh launch. `noteAgentLaunched` resets the record, so a start or exit left by an earlier run of the same conversation cannot be mistaken for this launch. A resume without an id, and every other harness, keeps a random launch id without start receipts.
- `src/bun/agent-launch-handoff.ts` reads only the task's latest launch record and binds to its `launchedAt`; a different value on any later poll abandons the note as "restarted", on every path before sending. Exited -> abandon. With start receipts: SessionStart -> type into the pane that sent it, else wait (badge after the boot window). Without them: type after the 5 s settle window. No launch record at all keeps the old pane rule.
- Every abandon goes through `abandon()`: the toast as before, plus a dev3 message to the launching task (subject `Launch of <seq:N> failed`, with `(variant I)` after the ref while its seq is shared). It carries no target, so it goes to the launcher's main agent. The message uses the default hold: the launcher is usually a busy agent the user types into.
- A Claude resume that exits before its SessionStart now gets the "early" verdict from `noteAgentExited` like a fresh launch: the card moves to user-questions with a badge.
- `src/bun/rpc-handlers/tmux-pty/task-launch.ts` / `src/bun/agents.ts`: a Claude resume (or other non-routed relaunch) with no account and Auto on routes through Auto like a fresh launch and pins the pick on the pane and the task. Codex and OMP resumes are never routed. Auto off keeps the visible default.

## Risks

- A new launch that registered nothing (old shared CLI) while an earlier exited launch is still in memory makes the handoff abandon a live agent, and the launcher gets a false "failed" message too. The note is lost, never typed into a shell; it clears on app restart.
- A user-initiated restart of the task during the wait also abandons the note and sends the launcher a "failed (restarted)" message.
- The 5 s settle is a guess for agents without a start receipt: an agent that dies later than that still gets the note typed into its shell.
- Routing a resume reserves Auto budget for a conversation that may be long; the router's estimate is the same as for a fresh launch.

## Alternatives considered

- **Find the account by where the transcript lives.** Impossible for subscription accounts: they share one `projects` folder.
- **Refuse to resume without a saved account.** Safe, but strands every task saved before accounts were pinned.
- **Gate every dev3-typed message on readiness.** That is #1792, reverted by #1794.
