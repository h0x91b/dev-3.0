Short: Paste logs up to 1 MB

The dev3 composer now takes messages up to about 1 MB, so a large log can be pasted and folded by the agent instead of shared as a file. A message too big for the chosen model's context is held before Send, with the estimate, the model and its window named, and goes through as soon as a model that holds it is picked. Messages other agents deliver stay at 100,000 characters.
