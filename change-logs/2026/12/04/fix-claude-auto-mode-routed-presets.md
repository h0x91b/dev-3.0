Short: Quieter auto mode on routed presets

Claude Code presets routed through the model catalog to a non-Anthropic provider now launch with `CLAUDE_CODE_AUTO_MODE_SERVER=0`, because only Anthropic's API can run auto mode's server-side check. Where Claude Code still has its own classifier this removes the "this session isn't eligible" notice and the held first action; where it no longer does, checked actions ask either way. A preset can restore the default with `CLAUDE_CODE_AUTO_MODE_SERVER=1` in its own env vars.

Suggested by @shamrai-nikita (h0x91b/dev-3.0#2496)
