# Held toasts are replayed, not summarized

## Context
Since `decisions/2026/12/24/hold-background-toasts-under-popups.md`, background toasts wait while a popup is open. On close they came back as one "N new notifications" card with a Show button, and equal messages were folded into one card with `×N`. The user found the card inconvenient and ugly: holding must not change what a notification looks like.

## Decision
- **Replay through the normal path.** `releaseHeld()` in `src/mainview/toast.tsx` hands every held toast, in arrival order, to `present()`, the same function a new toast goes through. The visible limit, the overflow bell, the agent-message deck and the full display time are therefore the usual ones. Origin and click target stay as resolved on arrival.
- **A card that was on screen when the popup opened** returns with the time it had left (`resumedMs`), without the entrance animation and without `role="alert"`, so a screen reader does not announce it twice.
- **The stack is ordered by arrival** (`slotId`). A result of the user's own action shown over the popup stays below the older news that joins it, and capacity drops the oldest first.
- **The `×N` count is gone** for ordinary toasts. It came with the summary card; before that the same message twice was two cards.
- **No sound or native notification repeats.** The toast layer sends neither: sounds arrive as `rpc:taskSound` and the native notification goes out before the toast, both at the time of the event, popup or not.

## Risks
Many held toasts mean only the newest five are seen (one on a narrow screen); the rest ring the task bell or stay in agent traffic, exactly as when that many arrive at once. A toast without a task has no bell and is lost from view, also as before.

## Alternatives considered
- Keep the summary and restyle it: it still hides what happened behind a click.
- Replay slowly, one card at a time: new timing rules, and news arrives even later.
