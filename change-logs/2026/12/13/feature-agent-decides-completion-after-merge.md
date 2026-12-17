Short: Agent decides when a merged task completes

When a watched PR merges, dev3 no longer pops "complete the task?" on its own for agents that report what they receive (Claude, Codex, Copilot, Cursor, omp, pi): the merged message asks the agent to finish any rollout, checks or monitoring first and then request completion itself. Other agents (including agy), a task where any watching pane runs one of them, and a message that never provably arrives keep dev3's own offer as before.

Contributed by @BnayaZil (h0x91b/dev-3.0#2597)
