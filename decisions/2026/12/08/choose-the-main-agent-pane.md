# Let the user choose a task's main agent

Partly superseded on 2026-12-21 by `decisions/2026/12/21/same-task-harness-chats.md`. In a task with added dev3 chats, the main pane owns terminal resume while the explicit primary agent owns routing and turn status.

## Context
The main agent (the `sessionState.panes` entry with `main: true`) gets task-addressed `dev3 message`s, arbitrates the card's Stop (`mainAgentBusyBeside`) and is the pane resume relaunches first. It was fixed to the launch agent. After a "+ Agent" handoff the agent doing the work was an extra, so messages and the card followed an idle or closed original. A handoff also always retold the worktree's newest transcript, with no way to pick whose.

## Decision
`withMainPane` (`src/shared/main-pane-entry.ts`) moves the role to a pane, puts it at index 0 and sets `main: false` on every other pane. Index 0 matters because resume relaunches `panes[0]` as the main agent. `setMainAgentPane` (`src/bun/main-agent.ts`) refuses hunters, the AI Review agent, dead or exited panes and the native backend, then sets the task's `agentId`/`configId` to the new main's (the same as a "+ Agent" launch writes them). Three entry points call it: the Layout menu's **Main agent** section (fed by `TaskPaneState.agentPanes`), the `setMainAgentPane` RPC, and `dev3 agent promote` (`src/bun/cli-agent-promote.ts`). When an agent runs `promote`, the user approves it first in the dialog, as a `make-main` session action. "+ Agent" gains three options:
- `handoffFromPaneId` retells one pane's own session id.
- `asMain` promotes the new pane in the same write that registers it.
- `closeSource` schedules the source's exit after its turn, reusing `scheduleExtraAgentExit` (`src/bun/handoff-takeover.ts`).

The exit binding is captured before the split, and the source is never closed while it is still the main agent. Closing the main agent implies `asMain`. The reverse holds too: a pane whose exit is scheduled cannot be made main, and `runExit` drops a pending exit if its pane became main anyway.

> Superseded in part by `decisions/2026/12/23/dev3-chat-handoff-make-main-and-close.md`: while a dev3 chat is primary, the terminal's main pane is a former main agent: closing it after a handoff does not imply `asMain`, and dev3 does not close its pane.

## Risks
The source closes even if the new agent then crashes on start; its conversation is still on disk and a task note records how to resume it. A promotion does not re-cut the window: the main-half layout (`src/bun/main-half-layout.ts`) follows `mainPaneEntry()`, so the promoted pane takes the left half only at the next pane join or exit, and not while the user keeps a window they arranged by hand. `task.accountId` is not moved with the role, which matches what a "+ Agent" launch already does to `agentId`. On the native backend these options are unavailable, and a promoted pane that sits in another tmux window is reachable from the CLI but not from the Layout menu while the main window holds one pane.

## Alternatives considered
Promoting an extra automatically when the main exits: rejected. A silent change of who receives messages is the confusion this fixes, and `extra-agent-exit-after-turn-end.md` deliberately never does it. A per-pane right-click menu: there is no such surface, and adding one is a new pattern; the Layout menu already owns pane-scoped actions (swap). A header button: the Session bar is at its four-control budget.
