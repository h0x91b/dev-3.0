# A dev3 task's restart, hibernate and peek without a terminal

## Context

A dev3 task (`agentId: builtin-dev3`) runs in dev3's own harness and has no tmux session, so every terminal-shaped feature either broke on it or was hidden: restart, hibernate, peek, `pr watch` delivery, conversations search, task delete/move, and the agent/pane CLI commands.

## Decision

- **Restart = a new conversation.** `HarnessConversations.restart` stops the running turn, appends `{ type: "new-conversation", generation }` to the task's `runs.jsonl`, drops what waited in the inbox for the old conversation (a queue the user stopped included: the restart is the user starting over, review 2585 W1), and queues the description first (nothing for a scratch placeholder, as at launch). An open view gets a `restarted` push and reads the new conversation. `harnessSessionId(taskId, records)` (`src/bun/harness/ledger.ts`) derives pi's session id from the newest generation (`dev3-<id>` for 0, `dev3-<id>-<n>` after), and `pendingQuestion`, `pendingApproval` and `lastRunHeld` only read the records after it. The old session file stays; search reads every generation (`isHarnessSessionFile`).
- **Hibernate = park.** The task keeps its conversation; messages are filed with `hold` and drain on wake (`wakeDev3Task`). The user's own send, answer and decision are refused until then, and the composer offers Wake.
- **Terminal-only commands refuse in words** (`src/bun/dev3-task-terminal.ts`), and `pr watch` delivers to the inbox.
- **The D2 folder follows the task**: deleted with it, copied then removed on a move.

## Risks

An older dev3 that opens the same ledger ignores `new-conversation` and keeps using `dev3-<id>`, the first conversation. The harness is experimental and behind a flag, and that dev3 would only show the old conversation, never lose data. A restart while another dev3 holds the turn's lock is refused rather than forced.

## Alternatives considered

- A `Task` field for the generation: it would need a schema change and a second source of truth, where the ledger already lives in the folder that moves with the task.
- Renaming the old session file away: this is a rename inside `~/.dev3.0`, which an older reader would trip over.
- Resuming the same conversation (as the terminal Restart does): the harness has no process to bring back, so a restart has to mean starting over.

Deferred: dev server, scripts and Find bugs for dev3 tasks. The first two now run headless (`decisions/2026/12/12/dev3-task-runs.md`); Find bugs stays hidden for the reason given there.
