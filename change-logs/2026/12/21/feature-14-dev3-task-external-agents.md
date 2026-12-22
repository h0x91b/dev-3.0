Short: Add terminal agents to dev3 tasks

A dev3 Agent task that never had a terminal can now take terminal agents such as Claude or Codex, through + Agent in its session bar or an agent's `dev3 agent spawn` after you approve the agent and configuration. They open in a Terminal tab beside dev3 Agent, which stays the task's primary agent: its conversation, status and card are never handed over, and once everything in that tab has exited the tab closes and the task stays open as before. This needs the tmux backend; on the native terminal backend and on Windows the option is not offered.
