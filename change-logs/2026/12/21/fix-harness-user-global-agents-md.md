Short: dev3 Agent reads your ~/.agents/AGENTS.md

The built-in dev3 Agent now puts the text of your global `~/.agents/AGENTS.md` into every turn's system prompt, its subagents' included, in its own block before the project's instructions; symlinked files and a symlinked `~/.agents` work, and a project `AGENTS.md` that links out of its checkout is no longer sent to the model, except a link to that global file, which arrives once as the global block.
