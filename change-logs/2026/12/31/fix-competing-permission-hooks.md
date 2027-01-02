Short: Permission hooks no longer wait

Claude Code and Codex now apply other permission hooks’ decisions without waiting for a chat reply. When another hook is present, Claude Code requests stay in the terminal to prevent a chat approval from overriding a denial. For Codex, where a denial takes priority, you can turn chat replies back on in Settings → Agents.

Suggested by @nadavsheinbein (h0x91b/dev-3.0#3348)
