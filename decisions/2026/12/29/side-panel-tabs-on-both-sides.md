# Side panel tabs stand on both sides of the chat

## Context

On a dock of 900 px or more, Session always took a 380 px column of its own, also when it was empty, and Topics got the rest. The user wanted Topics on one side of the chat and Session on the other, and wanted to hide tabs once for all tasks. A drag of one tab moved the whole dock. The dock's width was one value for every task, so a resize in one task changed all of them. The tab row shrank from 37 to 33 px when Output opened, because `+`, the tallest thing in it, went away with nothing left to open.

## Decision

- **One layout for all tasks, one width per task.** The side, order and hidden tabs are in `dev3-task-dock-layout` (`src/mainview/task-panels/dock-layout.ts`). The width is in `dev3-task-dock-widths`, per task and side, shared by the task's chats.
- **A panel opts in with `arrangeable` in its registry entry** (Session, Context, Topics). Artifact, Output, item and extension tabs follow the dock's usual side, `dev3-task-dock-side`, which is also the side of a tab nobody moved.
- **One front tab per side.** The dock state keeps the order in which panels came to the front; the front tab of a side is the newest one on it.
- **The dock on the usual side is one component wherever it stands.** Moving the whole dock changes CSS `order` only, so an artifact's iframe does not reload.
- **Both sides need about 1300 px.** Below that one dock shows all tabs, the left ones first, and the saved sides stay.
- **Only Hide is visible in the tab row, 37 px high.** The rest is in the menu on right-click, Shift+F10 and long press. With every tab hidden, a rail stays and a plain click opens the menu.
- **A hidden tab opened by a link shows in that task only**, until a reload or the next Hide. While Topics is hidden, a coordinator's questions are above the composer, as on a narrow screen.
- **No automatic column for Session**, for anyone.

## Risks

- The order inside a row changes only by drag, so not from the keyboard or by touch. The user wanted no menu entry that repeats the drag.
- Nothing in the tab row says that the menu exists.
- Old saved widths are not read: every task starts at the standard width once.
- An older dev3 version does not understand a Hide of one side and shows that dock.

## Alternatives considered

- **Hide for Session alone:** does not put two tabs side by side, and every next tab would need its own switch.
- **`+` and Move buttons kept in the row:** the row changed its height and carried controls that are rarely used.
- **A layout per task:** the user would have to hide the same tab in each new task.
- **Old width as the default for every task:** one task's choice would again decide for all others.
