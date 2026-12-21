Short: Coordinators hear about stuck children

An opted-in coordinator is now told once, through the normal `dev3 message` path, when a task it watches needs it: the agent exited or failed to launch, the task sits in review without having reported back, its PR merged while the task is still open, or a next check it set is due. It is event-driven (no polling, no model calls on a timer), never speaks to a hibernated, absent or questioning coordinator, never types into a prompt, and never repeats an event it already delivered.
