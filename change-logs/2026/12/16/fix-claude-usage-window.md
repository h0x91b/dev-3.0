Short: Ignore stale Claude usage readings

Claude sessions can no longer lower an account’s reported usage within the same quota window and mislead Auto. A later reset time immediately starts a new window, including after a manual reset. Projects that explicitly set CLAUDE_CONFIG_DIR to ~/.claude get a separate usage row after their next status line update.

Contributed by @diverru (h0x91b/dev-3.0#2615)
