Short: Agent folds big pasted blocks

The dev3 agent can fold a large pasted log, fenced block or image inside a user message into its own summary, which frees context while the rest of the message stays word for word. It can read the original back by line ranges with `context_read`. The conversation keeps the message whole and marks the folded block, and every "dropped", "summarized" and "folded" marker now shares one quiet style.
