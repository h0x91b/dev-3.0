Short: Stop TUI footer blinking

Fix continuous blinking in inline TUI footers (such as Cursor CLI) by deferring terminal paints while DEC mode 2026 synchronized output is active and briefly coalescing multi-chunk PTY redraw bursts so erase and repaint frames arrive together.

Contributed by @shamrai-nikita (h0x91b/dev-3.0#2469)
