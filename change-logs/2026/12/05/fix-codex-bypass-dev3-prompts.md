Short: Codex Bypass stops asking for dev3

Codex Bypass presets no longer prompt for dev3 commands such as `pane run` or `agent spawn`. The dev3 CLI now refuses those commands only inside Codex's sandbox and asks the agent to re-run them escalated, so Standard presets still get an approval prompt. The old `dev3.rules` file is removed from Codex homes.
