Short: Native OpenCode V2 sessions

An OpenCode agent can now opt into the V2 protocol in Settings → Agents: dev3 opens the full TUI with the preset's model, variant and agent, sends the task brief once, resumes each pane's exact conversation, and adopts its managed server after app quit or update; if that server died, dev3 starts a new one for the same saved session. Closing the pane or task stops its server; on Windows, dev3 resolves npm's `opencode.cmd` shim to launch the native executable without a visible console, verifies process identity and endpoint shutdown instead of trusting `taskkill`'s exit code, logs sanitized diagnostics, and keeps failed stops retryable while blocking lifecycle cleanup until shutdown is verified. Agents left on the default keep the V1 CLI unchanged.

Contributed by @gonpra (h0x91b/dev-3.0#2468)
