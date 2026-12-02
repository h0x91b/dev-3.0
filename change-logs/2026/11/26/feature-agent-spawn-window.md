Short: Spawn agents in a separate tab

`dev3 agent spawn --window [name]` opens the new agent in its own tmux tab of the task session (default tab `Agents`, found or created) instead of splitting the current one. The approval dialog names the tab, and `dev3 agent resume` reopens such an agent in the same tab. Exits of panes numbered %10 and above are now reported correctly, so their dead agent entries are cleaned up.

Contributed by @diverru (h0x91b/dev-3.0#2467)
