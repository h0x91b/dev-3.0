Short: Fix cross-harness account on agent spawn

Fixed `dev3 agent spawn` carrying a previous harness's account ID into a different harness (for example, Claude to Codex) when switching providers or applying a favorite in the approval dialog, which caused "Unknown codex account" failures; the account pill now also follows a preset's command override, like the launch does. Also ensured `dev3 agent spawn --json` always reports `ok` — `{ ok: true, ... }` on success and a structured `{ ok: false, error }` payload when the request fails or is declined, while still exiting non-zero.

Contributed by @nadavsheinbein (h0x91b/dev-3.0#2559)
