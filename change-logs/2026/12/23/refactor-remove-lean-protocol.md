Remove the "Lean agent protocol" setting and the `DEV3_LEAN_PROTOCOL` variable. It was an opt-in experiment that was never shown to work as well as the full protocol, so a launch that carries the dev3 protocol now always carries the full one; an old setting is ignored.

Contributed by @fallenfuzz (h0x91b/dev-3.0#2927)
