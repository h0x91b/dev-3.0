Short: Handoff note reaches dev3 Agent tasks

When an agent asked you to start a task and you picked the dev3 Agent, the launcher's handoff note was dropped with a "no agent is running" toast, because the note waited for a terminal pane that a dev3 Agent task never has. The note now joins that task's conversation inbox right after its description once the task finishes preparing; terminal agents are unchanged.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2835)
