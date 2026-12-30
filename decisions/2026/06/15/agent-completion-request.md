# 067 — Agent-initiated task completion via blocking CLI approval

Partly superseded on 2026-12-30 by `decisions/2026/12/30/completion-requests-survive-a-restart.md`: pending requests are no longer in-memory only, an unanswered one survives an app restart.

Amended on 2026-12-24 by `decisions/2026/12/24/completion-waits-for-the-users-reaction.md`: a request asked before the user reacted to the last answer is refused, and new work withdraws an open one, so it no longer waits forever.

Superseded on 2026-11-13 by `decisions/2026/11/13/opt-in-self-completion-with-force.md`: a task that was opted in to self-completion completes with `--force` and no dialog. Every other task still goes through the approval described here.

## Context

Only the user could move a task to `completed` (it destroys the worktree + tmux session); the CLI blocked it client-side in `DESTRUCTIVE_STATUSES`. Agents needed a way to signal "I'm fully done" — without being able to silently kill their own session. The agent must also learn from the CLI response whether the user approved or declined.

## Decision

`dev3 task move --status completed` now sends `task.requestCompletion` over the CLI socket and **blocks up to 10 minutes** (client-side timeout, `src/cli/commands/task.ts` → `requestCompletion`). The bun handler (`src/bun/cli-socket-server.ts`) registers a pending request in `src/bun/completion-requests.ts` and pushes `agentCompletionRequested` to the renderer, which shows a danger-styled `confirm()` with an "AI agent request" badge and accent border (`agentInitiated` option in `src/mainview/confirm.tsx`, listener in `App.tsx`). The renderer answers via the `respondToAgentCompletionRequest` RPC; on approve the handler runs the normal `moveTask` → completed, on decline the CLI exits with the new documented code 6 (`CLI_EXIT_CODE_COMPLETION_DECLINED`). `cancelled` stays fully forbidden via CLI.

## Risks

- Pending requests are in-memory only (user chose no persistence): an app restart drops the dialog and the CLI times out. Acceptable — the agent can simply retry.
- No server-side timeout: if the CLI dies, the dialog stays; a later user approval still completes the task (the write to the dead socket fails harmlessly). This is intentional — an AFK user's approval must not be lost.
- A repeat request for the same task joins the existing pending decision (`isNew` flag) instead of spawning a duplicate dialog.

## Alternatives considered

- New command `dev3 task request-completion` — rejected; agents already know `task move`, reuse keeps the surface minimal.
- Fire-and-forget push + persisted board badge — rejected by the user; live blocking dialog only, agent gets the verdict in the same invocation.
- Auto-adding a note on decline — rejected by the user; the exit-code-6 message tells the agent to keep working.
