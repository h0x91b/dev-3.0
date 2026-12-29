Short: Fewer calls for background commands

A command that dev3 Agent starts in the background and that ends within 10 seconds now returns its result at once instead of costing extra model calls. When several background commands or subagents end close together, an idle agent wakes once for all of them.
