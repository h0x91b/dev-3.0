Short: dev3 Agent follows your Claude rules

dev3 Agent chats now read the same instruction files and skills a Claude Code task does: `~/.claude/CLAUDE.md`, `~/.claude/rules/`, `~/.claude/skills/` (or the same files in the project's own Claude folder when it pins one through `CLAUDE_CONFIG_DIR`), and the project's `CLAUDE.md`, `.claude/CLAUDE.md`, `CLAUDE.local.md`, `.claude/rules/` and `.claude/skills/` (the project's only on your own branches, never on a PR review), and the composer's `/skill:` list offers them too.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2828)
