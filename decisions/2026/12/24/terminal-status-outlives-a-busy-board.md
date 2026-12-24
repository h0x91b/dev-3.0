# A terminal agent's card status outlives a busy board

## Context
A hook of a terminal agent moved its card with one write. Behind a locked `tasks.json` it failed after three tries of 5 s: the status and the red badge of a permission request were lost, and the open Claude approvals were rolled back. `turn-status-outlives-a-busy-board.md` had fixed this for dev3 Agent only.

## Decision
- **The first try is the same move as before** (`moveTerminalCard`, `src/bun/terminal-card-move.ts`), so nothing changes on a free board. Only a `FileLockTimeoutError` hands the status to `src/bun/card-delivery.ts`; every other error still reaches the hook. While a status waits, later hooks replace it without a try of their own.
- **Hooks judge the card by the status on its way** (`onItsWay`), and their approval state moves forward with it. Before a late write the delivery asks again whether a dev3 chat took the card over, or another pane still waits for the user.
- **The questions badge goes up after 1 s without the move, once.** `early-questions-badge.ts` keeps the landing move from raising a second one. The event carries the card's `movedAt` (`beforeMoveOf`), so an update of the unmoved card does not take the badge off. It is withdrawn when the status changes or gives way first. The renderer does not restore `beforeMoveOf` from storage, so after a crash the usual reconcile drops the badge.
- **Quit and restart wait up to 15 s** (`pending-card-moves.ts`): `holdQuitForCardMoves` in the `before-quit` gate, `restartWhenIdle`, and the headless shutdown. A second quit goes through at once. `dev3 remote stop` now gives the server 20 s before SIGKILL.

## Risks
- A terminal agent has no run ledger: a crash, or a board locked for longer than the 15 s at quit, loses the status until that agent's next hook.
- A hook can still wait 15 s for its first try, as before.
- A window reloaded while a move waits drops the early badge.

## Alternatives considered
- **Every hook move through the delivery from the start:** one path, but it changes the timing and order of nearly every move on the board to fix a rare case.
- **A stored outbox:** covers a crash too, at the price of another file written under the same load.
