# Side panel tabs stand on both sides of the chat

## Context

On a dock of 900 px or more, Session always took a 380 px column of its own, also when it was empty, and Topics got the rest. The user wanted Topics on one side of the chat and Session on the other, and wanted to hide tabs once for all tasks. A drag of one tab moved the whole dock. The dock's width was one value for every task, so a resize in one task changed all of them. The tab row shrank from 37 to 33 px when Output opened, because `+`, the tallest thing in it, went away with nothing left to open.

## Decision

- **One layout for all tasks, one width per task.** The side, order and hidden tabs are in `dev3-task-dock-layout` (`src/mainview/task-panels/dock-layout.ts`). The width is in `dev3-task-dock-widths`, per task and column, shared by the task's chats.
- **A panel opts in with `arrangeable` in its registry entry** (Session, Context, Topics, Output). Artifact, item and extension tabs follow the dock's usual side, `dev3-task-dock-side`, which is also the side of a tab nobody moved. Output has no "Hide everywhere" (`hideable: false`): it has its own Hide, and a failed server must stay easy to find.
- **Up to two columns on a side, made by the user only.** A tab goes into its own column when it is dragged to the edge of its column or by the menu, and back onto the neighbour's tabs the same way. The layout stores which tabs stand in the outer column (`outer`). Tabs that are not arrangeable always open in the inner column, next to the chat, so nothing but the user adds a column. A task whose inner column holds no arrangeable tab draws the side as one column.
- **One front tab per column.** The dock state keeps the order in which panels came to the front; the front tab of a column is the newest one in it.
- **The dock on the usual side is one component wherever it stands.** Moving the whole dock changes CSS `order` only, so an artifact's iframe does not reload.
- **Columns fold when room is short, and the saved layout stays.** The chat keeps 560 px and each column 360 px: two columns need about 1300 px, three about 1660, four about 2030. The left pair folds into one column first, then the right pair, then everything into one dock with the left tabs first. A wider window brings the columns back. Moving that whole dock is an explicit choice for every tab, so all of them stand on the new side once the window is wide again.
- **The tab row is 37 px high and shows two buttons, `…` and Hide.** `…` opens the menu for the front tab; right-click, Shift+F10 and long press open it for the tab under them. Each action has its own verb, because a list of "move" rows could not be told apart: Move left or right in the row, Split into a column of its own, Merge with the column beside it, Dock on the other side of the chat, Hide everywhere (in all tasks). The menu also opens Output, brings a hidden tab back and docks the whole panel on the other side. With every tab hidden, a rail stays and a plain click opens the menu.
- **A hidden tab opened by a link shows in that task only**, until a reload or the next Hide. While Topics is hidden, a coordinator's questions are above the composer, and a chip there counts the topics that wait and opens the tab: a topic that waits with plain text has no question card.
- **A log put away with Hide stays away by itself.** Output never comes to the front of a column while its saved view is `hidden`, and a column with nothing else counts as hidden. A failed server or the user opening the log ends it.
- **The width saved before this change is where a task starts** (`dev3-conversation-dock-width`, or `dev3-artifact-panel-width` for a terminal task), on the usual side only, until the task has its own. The old keys are read, never written. A double-click on the handle stores `0`, the standard width by choice.
- **No automatic column for Session**, for anyone.

## Risks

- An older dev3 version does not understand a Hide of one side and shows that dock.

## Alternatives considered

- **A free grid of splits, or three columns on a side:** the chat would lose its place, and hardly any window has the room.
- **A second column that opens by itself on a wide window:** this is the pinned Session column people wanted gone.
- **Hide for Session alone:** does not put two tabs side by side, and every next tab would need its own switch.
- **`+` and Move buttons kept in the row:** the row changed its height and carried controls that are rarely used.
- **A layout per task:** the user would have to hide the same tab in each new task.
- **A row with Hide alone:** nothing said that the menu exists, and the order inside a row could not be changed from the keyboard or by touch.
- **Every task starts at the standard width once:** people would lose a width they chose, and set it again in each task.
- **The old width on both sides:** two wide docks would squeeze the chat to its minimum at once.
