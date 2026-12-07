Short: Start after reuses the agent and login

A task set to start after another now starts on the agent and preset the awaited task ran on, unless one was picked when the start was set; a start you set also reuses that task's account and AWS profile (Auto picks again if the task ran on Auto). A start that an agent set still asks first, preselecting that agent, and its "Starts after #N" card menu now has a **Start without asking** checkbox: confirm the warning once and it starts by itself on the awaited task's agent and account.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2528)
