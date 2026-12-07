Short: Extra agents no longer end a busy task

A Claude agent in an extra pane (`dev3 agent spawn`) or a background `claude --bg` session finishing its turn no longer moves the card to review — or into AI review on unfinished code — while the task's own agent is still mid-turn; the card moves when the main agent stops.
