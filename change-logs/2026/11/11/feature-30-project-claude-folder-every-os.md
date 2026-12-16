Short: Per-project Claude folder on every OS

The "Each project uses its own Claude folder" setting now works on Linux and Windows: a project uses its own .claude there when the .credentials.json login file in it stays out of git (no repo holds the folder, or git ignores the file; dev3 adds the rule to .git/info/exclude at launch), and keeps ~/.claude when that file is tracked or when dev3 cannot hide it at launch. A settings.json that dev3 creates in that folder no longer shows as untracked in git status. Operations boards always use ~/.claude, and Windows paths in CLAUDE_CONFIG_DIR are normalized.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2282)
