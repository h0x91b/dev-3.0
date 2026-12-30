# Background toasts wait while a popup is open

Superseded in part on 2026-12-26 by `decisions/2026/12/26/replay-held-toasts.md`: there is no "N new notifications" card and no `×N` repeat count any more. When the last popup closes, what waited is replayed as ordinary toasts. The holding rules here are unchanged.

## Context
The toast stack draws above every modal (`decisions/2026/12/01/toast-layer-above-modals.md`), so that a viewer's own feedback stays visible. The same corner also carried agent traffic: a user writing an inline comment in the media viewer had the field covered ten times in a row.

## Decision
- **One rule in the toast layer.** `ToastHost` (`src/mainview/toast.tsx`) holds every toast marked `background: true` while `isPopupOpen()` (`src/mainview/popup-presence.ts`) is true, and takes the background toasts already on screen away when a popup opens.
- **A popup counts by itself** when it closes through `useEscapeKey` or `useOverlayLayer`, or has a dialog or menu role. The diff has neither, so its root carries `data-holds-toasts`. Hover previews and hover readouts do not count: nobody opened them, and sweeping the pointer over the header must not make toasts blink.
- **The docked artifact panel holds only while focus is inside it** (`data-holds-toasts="focused"`). It sits beside a live terminal for hours; holding for all that time would silence every notification of a working session.
- **Shown at once by default.** `background` marks the few push, agent and watcher call sites. A forgotten mark shows a toast too early; the opposite default would hide "could not add the comment" from the person who pressed the button. A test pins every toast in `App.tsx`.
- **After the last popup closes** (300 ms of grace, so one popup handing over to the next leaks nothing) one card appears: the held toast itself if there was one, otherwise "N new notifications" with **Show**, which brings back up to ten. The count is exact, and each task behind it gets its bell. A menu open for under 5 s with nothing new puts the hidden toasts back as they were.
- **Errors.** The result of the user's own action always shows at once. A background error (failed launch, failed board copy, failed update) is held like other news, and turns the summary red with "some with errors". A lost connection is not a toast: the connection pill and the sign-in screen report it as before, and an action that fails because of it shows its own error at once.
- **A toast over a popup is placed by measurement** (`src/mainview/toast-placement.ts`): its usual place at the top right while it covers no reachable field or button there (since 2026-12-29, was bottom centre first); otherwise the nearest free spot straight below on the right edge, and only then the lowest free spot, centred first. With no free spot it covers the least, fields counting most. A dialog that only asks for approval marks its panel `data-confirm-panel` and counts as taken as a whole, so a toast stays off it while there is room outside; when nothing outside it is free, the toast covers its text rather than its heading, any button or any field. Other dialogs do not count: a full-window viewer would push every toast out of the corner. The update prompt pinned in the same corner is hidden, still mounted, while a popup is open. Exception since 2026-12-29: a toast marked `keepsCorner` (the diff's comment-sent confirmation) stays at the top right, below the diff toolbar, so it does not jump when the diff closes on a task switch. The trade-off is that it may cover code there.
- **Repeats.** The same message from the same sender is one card with `×N`. Agent messages keep their own slot and `+N earlier`.
- Approval dialogs keep their own turn rules (`src/mainview/unsolicited-dialog-turn.ts`). The host still sends native notifications as before. The state is per page: a popup in one window does not hold toasts in another.

## Risks
A viewer left open holds toasts until it closes; bells for held `dev3 notify` toasts ring only then. Held toasts live in memory, so closing the window loses the cards, not the log entries behind them. While a toast is on screen or waiting, one `MutationObserver` watches the document; with nothing to decide it is disconnected.

## Alternatives considered
- A check in each popup: about 60 popups today, and every new one would have to remember it.
- Lowering the stack below modals: it hides the viewer's own results, the bug the 2026-12-01 record fixed.
- Holding all toasts: the same loss.
- A fixed bottom position for popup feedback: it covers the video controls, or the comment buttons on a phone.
