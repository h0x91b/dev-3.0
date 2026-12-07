Short: Bounded memory for images and terminal glyphs

Image thumbnails no longer keep every shared screenshot in memory for the whole session: thumbnails and the lightbox now share one cache capped at 30 images and 64 MB. The terminal's native glyph cache now budgets the ~38 KB each glyph canvas really costs in WebKit, holding up to 64 MB instead of the ~300 MB it could reach before, and keeps the glyphs still on screen when it evicts.

Suggested by @shamrai-nikita (h0x91b/dev-3.0#2370)
