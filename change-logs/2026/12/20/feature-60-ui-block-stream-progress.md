Short: Streaming UI blocks draw progressively

A dev3 UI block that is still streaming in a harness reply now draws each top-level element as soon as it closes, with a growing "≈N tokens" estimate for the rest next to "Drawing block…", so a large block no longer looks frozen until its fence closes. The estimate is counted from that block alone, and everything drawn early goes through the same sanitizer as the finished block.
