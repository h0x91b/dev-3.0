# A dev3 Agent turn's card status outlives a busy board

> Extended to terminal agents' hooks by `terminal-status-outlives-a-busy-board.md`, which also makes a quit wait for them.

## Context
A turn moved its card with one write. Behind a locked `tasks.json` that write gives up after three tries of 5 s, and `harness-turn-status.ts` only logged it. The badge and the notification were raised after the move, so they were lost too. The load bench lost 18 of 439 changes at 50 chats and 849 of 2,246 at 250.

## Decision
- **Alerts do not wait for the board.** `applyChange` (`src/bun/harness-turn-status.ts`) raises them as soon as it has read the card, once. Changes of one conversation are taken in, in order, without waiting for an earlier write, so `HarnessConversations.board()` no longer chains them. The terminal paths `parkFailedTurn`, `agent.exited` and the Codex approval hold also alert before they move.
- **One waiting status per card, the newest** (`src/bun/card-delivery.ts`). A change is worked out from the status still on its way, so a turn that starts and ends behind the lock lands in Your Review. Retries wait 1 s, doubling to 30 s, without end; at most 4 cards of a board are written at once.
- **Anybody else's move wins.** The wish remembers status, custom column and `movedAt` as read. A different status, a closed card or a move there and back drops it. A card put into a custom column stays there and only its status changes. The check runs again in the task's lifecycle queue (`moveTaskIf`).
- **A restart waits at most 15 s, or for a first failed try, not for the retries.** Nothing new is stored: at boot the run ledger gives the status again, now with the failure of the last run. A card outside Agent is Working is put right when a run began or a question closed after its `movedAt`.

## Risks
- The task's own lifecycle queue does not cover a second dev3 process: while our write waits for the lock, a column change there with the same status can still be overwritten. A status change cannot (`ifStatus`).
- An alert raised before a crash is raised again at boot when its card never moved: the badge died with the window. When the card already stands in Has Questions, boot stays silent.
- While the board cannot be read, a change waits, and so does its alert: it needs the card to tell whose turn it is. A plain read reports an unreadable board as an empty one, so `readCard` confirms "not found" with a strict read under the lock and drops the change only then. A `tasks.json` that does not exist counts as a successful read of an empty board.

## Alternatives considered
- **A longer lock timeout or more tries in `file-lock.ts`:** hides a stuck holder and still ends in a loss.
- **A persisted outbox:** a second source of truth beside the ledger, and one more file to write under the same load.
- **Only the board cache:** about four times faster writes, still no guarantee.
