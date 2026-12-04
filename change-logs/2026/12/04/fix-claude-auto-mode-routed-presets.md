Short: No auto-mode billing notice on routed presets

Claude Code presets routed through the model catalog to a non-Anthropic provider no longer show the "this session isn't eligible" auto-mode notice or hold the first checked action: dev3 turns off the server-side check, which only Anthropic's API can run, and a preset's own env vars still override it.

Suggested by @shamrai-nikita (h0x91b/dev-3.0#2496)
