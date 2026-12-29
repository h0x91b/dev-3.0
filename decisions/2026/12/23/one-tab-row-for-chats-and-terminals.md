# One tab row for dev3 chats and terminal windows

> Superseded in part on 2026-12-29 by `decisions/2026/12/29/no-tab-row-for-one-chat.md`: one conversation alone gets no row, and `+` opens a new terminal instead of asking for the ended one back.

## Context

A task with dev3 chats and a terminal, or a dev3 task that terminal agents joined, showed two tab rows: chats beside a generic "Terminal" tab, and the tmux windows inside the terminal. Reaching a window from a chat took two clicks, and a window that printed while a chat was open was invisible.

## Decision

`TaskTabs` is the one row: chats and tmux windows are siblings, the group that leads the task first. The window tab, `+`, menu and rename live in `window-tabs.tsx`, shared with `TerminalWindowNav`. The row owns `useTmuxWindows`, so a poll re-renders only the row; `TaskTerminal workspaceTabs` draws its children with no window bar and no poll, at the same tree position. Arrows move focus and Enter activates, for chats too. On a narrow row the terminal's actions wrap to a second line, so the tabs keep the full width. The row also carries the terminal's Full width toggle at its right end and remembers whether panes stand side by side.

The terminal's actions, its Primary badge, ✦ and the window names follow the main pane (`TmuxWindowEntry.paneIds`), not the home window: home follows the agent pane last focused, so Stop agent could sit on another agent's tab.

Hide terminal and Show terminal are gone: the row no longer spends a tab on the terminal as a whole. An ended terminal of a chat-led task leaves `+`, which asks for it back and shows the resume offer on one "Terminal" tab, dismissed with its ×. The ended mark clears when a window the previous read did not have appears. The host closes the last window when `terminalIsSecondary`, after the same agent confirm, and so offers the header's close-window button on it.

## Risks

An ended mark is per window of the app and is not stored. A task with a terminal agent in the lead keeps its last window.

## Alternatives considered

Keeping two rows and only moving the output dot up would still cost two clicks. Flattening panes into tabs would hide the split layout tmux owns.
