Short: Page memory log for diagnosing growth

On macOS the desktop app now logs its WebKit page and GPU process memory every five minutes, next to counts of terminals, canvases, glyph caches and images, so a page that grows to gigabytes leaves a record of what grew with it. The lines are local and anonymous; docs/diagnostic-logs.md explains how to collect and share them.

Suggested by @shamrai-nikita (h0x91b/dev-3.0#2370)
