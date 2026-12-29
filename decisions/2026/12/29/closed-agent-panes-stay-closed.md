# An agent whose pane was closed is not restored

## Context

Reviewers closed with `tmux kill-pane` came back on every wake and resume. tmux fires no `pane-exited` for `kill-pane`, and the `after-kill-pane` hook only re-cut the window, so the closed agents stayed in `sessionState.panes`, the list every restore starts from. Each review round added more. A later normal pane exit cleaned the whole list, which hid the bug.

Separately, a saved extra agent with no conversation id was resumed on "the latest" one, which another pane could already have open.

## Decision

`forgetClosedAgentPanes` (`task-launch.ts`) drops saved agents whose recorded pane is gone. It runs on the `after-kill-pane` hook, and before the agents are stopped for a hibernate, a completion or another teardown. The second run covers `kill-window` and kills made while the app was down.

An open pane is what counts, not a running process: an agent that crashed leaves its pane open and is still restored. When the main agent's pane is gone too, its entry is parked, so its conversation can be resumed.

It changes nothing when tmux gives no answer or lists no panes (`readPaneIds` returns null on an error, unlike `listPaneIds`): a silent tmux must not detach live agents. An entry with no pane id yet is mid-launch and is left alone.

A resume no longer starts an extra agent without a conversation id, with or without `--allow-agent-latest`; it drops the entry and raises a badge, as a reopen does. Such an extra no longer refuses the whole `dev3 agent resume`. The flag now concerns the main agent only.

## Risks

- Entries that went stale before this change are dropped at the next kill, hibernate or completion. A crash before that restores them once more.
- A completed task has no terminal left to compare with, so its old entries come back once on a reopen. No stored data is migrated.
- An extra whose CLI never reports a conversation id (OpenCode V1) is not restored on resume.

## Alternatives considered

Changing only the instructions to use `dev3 agent exit`: rejected, since prefix + x and any script still close panes directly. Dropping agents whose process is dead: rejected, a crash would lose them.
