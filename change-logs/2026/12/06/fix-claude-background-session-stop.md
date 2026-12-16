Short: Background Claude sessions reach review

A Claude Code background session (started with `claude --bg` and running under `claude daemon`, outside the task's terminal pane) now moves its task to the review lane when a turn ends, instead of leaving the card stuck on Agent is Working. Nested `claude -p` runs still never move the card.

Suggested by @shamrai-nikita (h0x91b/dev-3.0#2439)
Contributed by @Prasad8830 (h0x91b/dev-3.0#2514)
