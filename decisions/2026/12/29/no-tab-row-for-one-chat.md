# No tab row for one conversation

## Context

A task that began on a terminal agent and was taken over by a Bobr chat kept its tab row after the terminal ended: one tab, and a `+` that brought the ended terminal back. The user: with one tab there is nothing to switch, and after the move the task should be like one that began on Bobr.

## Decision

- `TaskTabs` draws nothing while the task has one conversation and no terminal, but stays mounted and keeps polling, so a terminal opened elsewhere (`dev3 agent spawn`, another window) brings the row back.
- A task a chat leads (`isChatLed`) has the header's **New terminal**, and the row's `+` takes the same path. `openUserTerminal` opens a plain shell and records `Task.userTerminal`, so `read_terminal`, the busy-shell confirms and hibernation treat it as in a dev3 task.
- Before the shell starts, the ended agents' entries are parked with no pane id: a new tmux server hands the same ids out again, and a message for the old agent would reach the shell. Nothing is deleted: "Restart agent session" in the task menu still resumes them while the task counts as connected.
- The "reopened" state of an ended terminal and its resume offer in the row are gone.
- Asleep, the terminal gets a tab only while it holds agents to wake.
- A row that appears above the chat takes its height from the view. `useTranscriptScroll` moves the content by as much, so the line being read stays where it is on the screen.

## Risks

Right after a task opens, the row waits for the first window read, so it can appear a moment after the chat. On the native terminal backend an ended terminal is noticed after two empty reads.

## Alternatives considered

Keeping the row while the old terminal can be resumed: the lone tab would stay for good. A header button that reopens the old session: the user wants a new terminal, not the old agent.
