Short: Remove an inline discussion for good

An inline discussion in a dev3 Agent chat has a second button, "Resolve and remove", for side questions worth nothing later. The thread disappears from the chat at once and cannot be reopened. The agent still knows it until the next compaction or context cleanup, so the prompt cache is not lost. Then the thread is left out of the summary and its text is erased from the chat's files. Work the agent did because of it stays.

Also fixed: a discussion no longer loses its place in the text when the theme changes.
