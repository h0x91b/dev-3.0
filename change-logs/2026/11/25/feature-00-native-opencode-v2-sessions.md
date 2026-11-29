Short: Native OpenCode V2 sessions

An OpenCode agent can now opt into the V2 protocol in Settings → Agents: dev3 then opens the full TUI with the preset's model, variant and agent, sends the task brief once, and resumes each pane's exact conversation. Managed servers survive app quit or update and are adopted on reconnect; if a server died, dev3 starts a new one for the same saved session. Closing the pane or task stops its server. On Windows, dev3 resolves npm's `opencode.cmd` shim to launch the native server executable without a visible console window. Agents left on the default keep the V1 CLI unchanged.

Contributed by @gonpra (h0x91b/dev-3.0#2468)
