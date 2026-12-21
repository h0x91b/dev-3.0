Short: Abort one running tool call

A running bash command or subagent in a dev3 Agent chat now has its own Abort on its row: it cancels just that call (killing the command's process group or stopping the subagent), keeps its partial output, tells the agent not to rerun it, and lets the other calls of its batch and the turn go on. The global Stop is unchanged.
