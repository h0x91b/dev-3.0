Short: Agent decides when a merged task completes

When a watched PR merges, dev3 no longer pops "complete the task?" on its own: the merged message asks the agent to finish any rollout, checks or monitoring first and then request completion itself. If the agent never receives the message, dev3 still offers completion after 10 minutes as before.
