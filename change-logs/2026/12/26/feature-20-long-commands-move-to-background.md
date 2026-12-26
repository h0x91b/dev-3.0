Short: Long commands no longer hold dev3 Agent

A command dev3 Agent waits for moves to the background by itself after 2 minutes, so the agent can go on with other work or end its turn and wake up when the command ends. When you send a message or a review, a command that has run for 10 seconds makes room at once, and the agent reads you at its next step. It stays the same command: nothing is stopped, started again or lost, and the time limit the agent gave still counts from the start. Subagents do this too, and hand in their result only once their own commands have ended.
