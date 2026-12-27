Short: Subagents survive a restart

Subagents of a dev3 Agent no longer hold up an update, a restart or a quit until they finish. Each stops after its current step and goes on by itself at the next start, with the same name, history, model and remaining time. After a crash they go on too: a command that was cut off is never run again unasked, the subagent checks first what it did.
