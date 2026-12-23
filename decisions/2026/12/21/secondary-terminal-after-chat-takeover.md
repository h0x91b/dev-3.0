# The terminal is optional once a dev3 chat is primary

> Superseded in part on 2026-12-23 by `decisions/2026/12/23/one-tab-row-for-chats-and-terminals.md`: Hide terminal / Show terminal are removed, chats and tmux windows share one row, and an ended terminal is asked for with `+`.

## Context

After Migrate to dev3 (or Make primary on a chat) the user saw the Terminal tab first and selected in any window that had not run the migration. Exiting the old agent's last shell replaced that tab with the terminal-only "Terminal session ended" screen offering Resume, Complete and Cancel, although the chat was working. The hidden `TaskTerminal` also called `getPtyUrl` on mount, which restores, offers recovery or launches a fresh agent when the tmux session is gone.

## Decision

The primary tab leads (`TaskAgentTabs`): with a chat primary the order is primary chat, other chats, Terminal. A window with no stored choice shows the primary (`harness/chat-selection.ts`, an explicit Terminal choice is now stored as `""`). The host decides, not the view: `getPtyUrl` without `resume` for a task whose primary is a chat (`primaryChat`, so harness on) attaches to a live session or answers `{ ended: true }`, restoring and launching nothing (`terminal-attach.ts`). A renderer-side flag raced the agent list: the terminal mounted before the chats were known and its first request went out as a plain restore. `TaskTerminal secondary` reports the end through `onEnded` instead of the dead-end screen, and the workspace drops the tab and falls back to the primary; before it knows a chat took over it shows the resume offer, never a launch. Hide terminal / Show terminal are view-only, per window, keyed to the primary they were made under. Show on an ended session shows the existing recovery offer; Resume appears only for a stored conversation, so nothing starts the old agent without a click. Identity rows name the primary chat through `taskShownAgentIds`; hooks and launches keep `taskRunningAgentIds`.

## Risks

A session resumed elsewhere (CLI) while the tab is dropped stays out of view until Show terminal. Older builds still restore a chat-primary task's terminal on open, as before. `dev3 peek` still reads only the terminal of a mixed task.

## Alternatives considered

Auto-closing the tmux session after the handoff would kill running work. Keeping the tab with an inline "ended" card still needs a dismissal and leaves a dead surface beside a live chat. Server-side session liveness pushes to hide the tab would duplicate what `ptyDied` and `getPtyUrl` already say.
