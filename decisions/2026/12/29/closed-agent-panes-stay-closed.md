# An agent whose pane was closed is not restored

## Context

Reviewers closed with `tmux kill-pane` came back on every wake and resume. tmux fires no `pane-exited` for `kill-pane`, and the `after-kill-pane` hook only re-cut the window, so the closed agents stayed in `sessionState.panes`, the list every restore starts from. Each review round added more. A later normal pane exit cleaned the whole list, which hid the bug.

Separately, a saved extra agent with no conversation id was resumed on "the latest" one, which another pane could already have open.

## Decision

`forgetClosedAgentPanes` (`task-launch.ts`) drops saved agents whose recorded pane is gone. It runs on the `after-kill-pane` hook, before the agents are stopped for a hibernate, a completion or another teardown, and before a resume or restart replaces a terminal. The last two cover `kill-window` and kills made while the app was down. The hook's session name is resolved from the stored tasks, because after an app restart no terminal may be open yet.

An open pane is what counts, not a running process: an agent that crashed leaves its pane open and is still restored.

When no agent pane is left, only the main entry and the pane that just exited are parked, so their conversations can be resumed; with no pane named and no main entry, every removed agent is parked: an agent that comes back once is better than a task with nothing to resume. An entry that never got a pane was not closed, so it is parked too. While other panes are still live, every other removed agent was closed on its own and is dropped.

A pane the user moved to another tmux session is not closed: when a recorded pane is missing from the task's session, the whole server is listed first. Closing the main pane while exactly one agent stays open makes that agent the task's main agent, the same as the app's own Close pane.

It changes nothing when the pane listing is empty or fails: a silent tmux must not detach live agents. An entry with no pane id yet is mid-launch and is left alone.

A resume no longer starts an extra agent with no saved conversation id, whatever its CLI, with or without `--allow-agent-latest`; it drops the entry and raises a badge, as a reopen does. Codex has no launch flag for an id and reports it only through its hooks, so on a resume its extra is looked up first: a conversation of this worktree and run that only it could own is resumed by id. One that another agent without an id could own too starts nobody, and those extras stay saved. Such an extra no longer refuses the whole `dev3 agent resume`, so that flag concerns the main agent only. On tmux, an extra that had a pane and a saved id, but whose CLI cannot resume, still refuses it; the native backend starts no extra, so none refuses there. A restart the user asks for stops live agents, so it refuses in both cases, except for a parked extra: it has no pane to stop. The keep-alive watchdog restarts on the main agent's exit, so on tmux it refuses too while an extra that would not come back on its own conversation (no saved id, conversation not found, agent record deleted) is still running, and tries later when it cannot tell. An extra that could not be started, including one whose saved conversation was not found, is parked, so a later pane exit cannot remove it. A later resume starts a parked extra only on its own conversation, never on a new one.

A reopen follows the same rule as a resume: an extra it does not restore is dropped only when it has no saved conversation id. With one it stays parked, whether its agent record is gone, its CLI cannot resume or the conversation was not found. The exception is a `none` verdict of the Codex selector: with nothing to resume, a parked entry would make the selector refuse every later Resume of the whole task.

## Risks

- Entries that went stale before this change are dropped at the next kill, hibernate or completion. A crash before that restores them once more.
- If every pane of the session is gone at once, a crash and a close look the same, so every entry is kept.
- A completed task has no terminal left to compare with, so its old entries come back once on a reopen. No stored data is migrated.
- An agent pane moved to another tmux session outlives a hibernate or a completion, as before. A resume, wake, restart or reopen refuses while it runs, so its conversation is not opened twice. A reopen checks before its first write and before the worktree, because a failed preparation removes the folder; one cut off by the end of dev3 checks again when it goes on. That later refusal cleans up neither the folder nor the terminal, which would stop the agent, and puts the card back into its finished column, because a start from To Do would drop the saved agents. A moved pane whose agent ended and left its shell does not refuse.
- An extra whose CLI never reports a conversation id (OpenCode V1) is not restored on resume.

## Alternatives considered

Changing only the instructions to use `dev3 agent exit`: rejected, since prefix + x and any script still close panes directly. Dropping agents whose process is dead: rejected, a crash would lose them.
