# A chat added to a terminal task docks its side panels like any dev3 chat

Superseded in part on 2026-12-28 by `decisions/2026/12/28/task-dock-visibility-per-task.md`: Hide is one choice per task, no longer an app-wide flag.

## Context

A chat added beside a terminal agent (`Task.harnessChats`) showed its side panels as a drawer at every pane width. A
drawer closes on any pointer down or focus outside it, so on a 1920 px window a click in the message field hid the
Session panel the user had just opened. A standalone dev3 task kept the same panel in a column.

## Decision

`TaskDock` picks the drawer by room alone, the same way for every dev3 conversation: a pane under 1180 px
(`DEV3_DRAWER_BELOW`), or one where a pinned Explorer leaves under 920 px (`DEV3_DRAWER_BELOW_FREE`: the 360 px minimum
dock plus 560 px for the chat and the resize handle). On a wide pane an added chat therefore starts with its panels shown unless the app-wide Hide flag is set. The dock no longer
knows an added chat from a standalone one: every dev3 dock keeps its tab strip, because the strip carries Hide.

The pinned Explorer sits inside the measured pane, so every dev3 dock is now fitted to the pane minus the Explorer
(`explorerWidth`, zero while the Explorer is not on screen).
Before, a wide saved dock beside a wide Explorer could leave the chat no width at all.

## Risks

An added chat opens narrower than before on a wide pane until the user hides the panels. With the Explorer at its
560 px maximum the panels are a drawer up to a 1480 px pane, for standalone dev3 chats as well, and a click in the
chat closes it there. Dragging a pinned Explorer wider can turn the column into a closed drawer.

## Alternatives considered

- Keep the drawer open while the user types: it covers the right part of the composer and its Send button.
- A column that starts closed for added chats only: a second open state beside the Hide flag, for one kind of chat.
