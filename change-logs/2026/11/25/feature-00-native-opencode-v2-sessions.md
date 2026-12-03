Short: Native OpenCode V2 sessions

An OpenCode agent can now opt into the V2 protocol in Settings → Agents: dev3 opens the full TUI with the preset's model, variant and agent, sends the task brief once, resumes each pane's exact conversation, and adopts its managed server after app quit or update; if that server died, dev3 starts a new one for the same saved session. Closing the pane or task stops its server; unreachable saved servers are discarded on macOS and Linux, while authentication mismatches remain errors. On Windows, dev3 resolves npm's `opencode.cmd` shim to launch the native executable without a visible console, verifies process identity and endpoint shutdown instead of trusting `taskkill`'s exit code, and keeps failed task stops retryable. Setup watches expire after one hour, with a notice when a V2 prompt was not sent. Agents left on the default keep the V1 CLI unchanged.

Contributed by @gonpra (h0x91b/dev-3.0#2468)
