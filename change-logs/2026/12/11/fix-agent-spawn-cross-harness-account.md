Short: Fix cross-harness account on agent spawn

Fixed `dev3 agent spawn` carrying a previous harness's account ID into a different harness (for example, Claude to Codex) when switching providers or applying a favorite in the approval dialog, which caused "Unknown codex account" failures. Also ensured `dev3 agent spawn --json` emits a structured `{ ok: false, error }` payload on failure or decline while exiting non-zero.
