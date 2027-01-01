Short: Completion requests survive a restart

An agent's unanswered request to complete a task is no longer lost when dev3 restarts, for example during an automatic update. The dialog comes back and can still be answered. A late approval is refused when the task's description changed since the agent asked, or another running dev3 already got new work or an answer for the task.

Contributed by @diverru (h0x91b/dev-3.0#3336)
