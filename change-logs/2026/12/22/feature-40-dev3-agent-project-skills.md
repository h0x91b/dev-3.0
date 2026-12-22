Short: dev3 Agent reads project skills

dev3 Agent now loads the skills in the task's own worktree (`.agents/skills` and `.claude/skills`) beside your global ones, and the message box lists them with where each comes from. A project skill replaces a global one of the same name; type `/skill:global:<name>` to use the global one anyway. Skills in someone else's code, such as a pull request under review, are never loaded.
