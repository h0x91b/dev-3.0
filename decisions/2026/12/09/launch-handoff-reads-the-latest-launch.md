# The launch handoff reads the task's latest launch; a resume with no account routes through Auto

## Context

A coordinator reopened a task whose card had lost its account. The resume fell to the account registry's hidden `activeId`, a metered API login the user had selected once and then hidden behind "Auto". The agent wrapper refused that config dir and exited 2 within a second. `deliverLaunchHandoff` then typed the peer-launch note into the bare shell, and the launching agent was told the launch succeeded.

## Investigation

- A Claude resume has no pre-assigned session id, so `launchTaskPty` registers it under a random launch id with no start receipts. `agentSessionRecord(task, conversationId)` found nothing, and the handoff took the "old CLI without receipts" branch, which types at once. The latest launch record already carried `exitedAt`.
- A Claude resume never sends a start receipt: the SessionStart hook matcher (`CLAUDE_SESSION_START_MATCHER`) is `startup|clear|compact` and the CLI drops non-context sources before reporting. Registering a resume with start receipts would make a healthy one wait for the 30-minute ceiling and lose its handoff. Registering it under its conversation id would also let a `launchFailure` keyed by that id equal the id pane 0 still holds, so `mainAgentNeverStarted` turns true and the next Resume starts the conversation over.
- `routesAccount = !resume` kept every resume out of Auto. Choosing Auto in settings sets a flag and leaves `activeId` as it was, so `resolveAccountIdOverride` still returned the hidden login.
- Subscription account dirs symlink `projects` to `~/.claude/projects`, so any of them can resume a conversation another one started. Codex keeps conversations inside the account home.

## Decision

- `src/bun/agent-launch-handoff.ts` reads only the task's latest launch (`latestAgentLaunch` in `src/bun/agent-session-receipts.ts`) and binds to its id; a different id on any later poll abandons the note as "restarted", before anything is sent. Exited -> abandon. With start receipts (a fresh Claude launch): SessionStart -> type into the pane that sent it, else wait (badge after the boot window). Without them (Codex, Gemini, a Claude resume, which gets a random launch id per invocation): type after the 5 s settle window. No launch record at all keeps the old pane rule.
- A main pane that is `parked` means the launch ran no agent (a refused or notice-only launch): the handoff abandons with a "no agent was started" reason whatever the receipts say, so it never types into that shell.
- Every abandon goes through `abandon()`: the toast as before, plus a dev3 message to the launching task (subject `Launch of <seq:N> failed`, with `(variant I)` after the ref while its seq is shared). It carries no target, so it goes to the launcher's main agent. The message uses the default hold: the launcher is usually a busy agent the user types into.
- A Claude resume that exits non-zero is a "crashed" verdict like any other launch: the card moves to user-questions with a badge, and the failure is keyed by the launch id, never by the conversation id.
- `src/bun/rpc-handlers/tmux-pty/task-launch.ts` / `src/bun/agents.ts`: a Claude resume (or other non-routed relaunch) with no account and Auto on routes through Auto like a fresh launch and pins the pick on the pane and the task. Auto considers only accounts the user can use (`canUse`, visibility), and Codex and OMP resumes are never routed. Auto off keeps the visible default. A reopen that finds no usable account opens a shell with the reason instead of failing preparation.

## Risks

- A new launch that registered nothing (old shared CLI) while an earlier exited launch is still in memory makes the handoff abandon a live agent, and the launcher gets a false "failed" message too. The note is lost, never typed into a shell; it clears on app restart.
- A user-initiated restart of the task during the wait also abandons the note and sends the launcher a "failed (restarted)" message.
- The 5 s settle is a guess for agents without a start receipt: an agent that dies later than that still gets the note typed into its shell, and a sequential setup script that runs longer than 5 s still receives the note (before this change the note was typed at once).
- A stale `parked` main pane read before a relaunch persists its new pane would abandon the note; a peer launch starts a task with no panes, so this needs a task that was parked before it was launched.
- Routing a resume reserves Auto budget for a conversation that may be long; the router's estimate is the same as for a fresh launch.

## Alternatives considered

- **Find the account by where the transcript lives.** Impossible for subscription accounts: they share one `projects` folder.
- **Refuse to resume without a saved account.** Safe, but strands every task saved before accounts were pinned.
- **Gate every dev3-typed message on readiness.** That is #1792, reverted by #1794.
