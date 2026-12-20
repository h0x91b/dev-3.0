Short: A readable tool call tab

A tool call opened as a dock tab in a dev3 conversation now reads like the Workbench design: the tab is named after its target ("bash · bun run test:bun", "read · worktree-cleanup.ts") instead of raw JSON, the heading shows the call with its outcome and duration, what failed sits on top, an unknown tool's arguments are a key and value list, and the output is a framed block where only failing lines are red.
