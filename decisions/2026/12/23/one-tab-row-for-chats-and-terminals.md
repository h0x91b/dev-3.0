# One tab row for dev3 chats and terminal windows

## Context

A task with dev3 chats and a terminal, or a dev3 task that terminal agents joined, showed two tab rows: chats beside a generic "Terminal" tab, and the tmux windows inside the terminal. Reaching a window from a chat took two clicks, and a window that printed while a chat was open was invisible.

## Decision

`TaskTabs` is the one row: chats and tmux windows are siblings, the group that leads the task first. The window tab, `+`, menu and rename live in `window-tabs.tsx`, shared with `TerminalWindowNav`. The row owns `useTmuxWindows`, so a poll re-renders only the row; `TaskTerminal workspaceTabs` draws its children with no window bar and no poll, at the same tree position.

Hide terminal and Show terminal are gone: the row no longer spends a tab on the terminal as a whole. An ended terminal of a chat-led task leaves `+`, which asks for it back and shows the resume offer on one "Terminal" tab, dismissed with its ×. The ended mark clears when a window the previous read did not have appears. The host closes the last window when `terminalIsSecondary`, after the same agent confirm.

## Risks

An ended mark is per window of the app and is not stored. The header's close-window button now closes a chat-led task's last window too. A task with a terminal agent in the lead keeps its last window.

## Alternatives considered

Keeping two rows and only moving the output dot up would still cost two clicks. Flattening panes into tabs would hide the split layout tmux owns.
