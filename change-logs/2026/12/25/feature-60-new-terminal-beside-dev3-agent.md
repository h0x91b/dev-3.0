Short: Open your own terminal beside dev3 Agent

A dev3 Agent task now has a "New terminal" button in its header, and in Task actions on a phone. It opens your own shell in the task's worktree, in a tab beside the chat, with the project's variables and ports. The shell keeps running when dev3 restarts.

Closing its tab, hibernating or completing the task first names the command that still runs there. An agent added with "+ Agent" opens in a tab of its own instead of splitting your shell, and a shell left open beside an agent keeps its tab once that agent exits. macOS and Linux with tmux for now.
