Short: Neutral reason for unlisted Codex models

The launch picker no longer labels a model "Not on your plan" just because the installed agent CLI's catalog leaves it out — an older Codex omits models a newer one lists for the same account, and a current one omits retired models. Such models now read "Not available" with a hint that names no single cause, and when the model's known minimum Codex version is newer than the installed one the picker says "Update Codex" and names both versions. The picker and the launch-time version notice now ask the same per-binary `codex --version` probe for the binary a launch actually runs, a custom executable included.

Suggested by @ittaiz (h0x91b/dev-3.0#2515)
