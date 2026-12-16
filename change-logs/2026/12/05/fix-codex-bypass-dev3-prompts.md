Short: Codex Bypass stops asking for dev3

On macOS, Codex Bypass presets no longer prompt for dev3 commands such as `pane run` or `agent spawn`. The dev3 CLI now refuses those commands only inside Codex's sandbox and asks the agent to re-run them escalated, so Standard presets still get an approval prompt, and the old `dev3.rules` file is removed. Linux and Windows keep the execpolicy rules, so Bypass still prompts there.

Contributed by @diverru (h0x91b/dev-3.0#2511)
