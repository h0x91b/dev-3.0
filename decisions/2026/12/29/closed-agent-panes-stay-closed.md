# An agent whose pane was closed is not restored

## Context

Reviewers closed with `tmux kill-pane` came back on every wake and resume. tmux fires no `pane-exited` for `kill-pane`, and the `after-kill-pane` hook only re-cut the window, so the closed agents stayed in `sessionState.panes`, the list every restore starts from. Each review round added more. A later normal pane exit cleaned the whole list, which hid the bug.

Separately, a saved extra agent with no conversation id was resumed on "the latest" one, which another pane could already have open.

## Decision

`forgetClosedAgentPanes` (`task-launch.ts`) drops saved agents whose recorded pane is gone. It runs on the `after-kill-pane` hook, before the agents are stopped for a hibernate, a completion or another teardown, and before a resume or restart replaces a terminal. The last two cover `kill-window` and kills made while the app was down. The hook's session name is resolved from the stored tasks, because after an app restart no terminal may be open yet.

An open pane is what counts, not a running process: an agent that crashed leaves its pane open and is still restored.

When no agent pane is left, only the main entry and the pane that just exited are parked, so their conversations can be resumed; with no pane named and no main entry, a sole removed agent is parked. An entry that never got a pane was not closed, so it is parked too. While other panes are still live, every other removed agent was closed on its own and is dropped.

It changes nothing when the pane listing is empty or fails: a silent tmux must not detach live agents. An entry with no pane id yet is mid-launch and is left alone.

A resume no longer starts an extra agent with no saved conversation id, whatever its CLI, with or without `--allow-agent-latest`; it drops the entry and raises a badge, as a reopen does. Such an extra no longer refuses the whole `dev3 agent resume`, so that flag concerns the main agent only. On tmux, an extra with a saved id whose CLI cannot resume still refuses it; the native backend starts no extra, so none refuses there. A restart the user asks for stops live agents, so it refuses in both cases; the keep-alive watchdog does not. An extra that could not be started, including one whose saved conversation was not found, is parked, so a later pane exit cannot remove it.

## Risks

- Entries that went stale before this change are dropped at the next kill, hibernate or completion. A crash before that restores them once more.
- If every pane of the session is gone at once, a crash and a close look the same, so every entry is kept.
- A completed task has no terminal left to compare with, so its old entries come back once on a reopen. No stored data is migrated.
- An extra whose CLI never reports a conversation id (OpenCode V1) is not restored on resume.

## Alternatives considered

Changing only the instructions to use `dev3 agent exit`: rejected, since prefix + x and any script still close panes directly. Dropping agents whose process is dead: rejected, a crash would lose them.
