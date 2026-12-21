Short: Rebase works on tasks without tmux

The task Rebase button now runs git directly in the task's worktree instead of opening a terminal pane, so it works on native-terminal tasks and coordinators that have no tmux session. A clean rebase just refreshes the git bar; if git refuses or stops on conflicts, a popup explains what happened and offers Try again, or Continue and Abort for a paused rebase, which stays reachable from a "Resolve rebase" button. When conflicts are predicted but no agent terminal can take the AI rebase, the same popup offers Start rebase instead of a dead-end toast.
