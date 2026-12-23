# The terminal line limit is left-aligned and released for side-by-side panes

## Context

On a very wide screen the task terminal ran past 300 columns. The fix narrows the terminal's box, so the PTY gets fewer columns and the program re-wraps; nothing is clipped.

## Decision

- **130 columns, left-aligned** (`src/mainview/terminal-width.ts`).
- **Any left-right split in the active tab releases the limit**, zoomed or not. tmux draws all panes on one canvas, so the limit cannot apply per pane, and zooming must never make a pane narrower. tmux reports this from `window_layout`, which ignores zoom.
- **A foreign grid releases it too** (native observer, tmux sized elsewhere), so another viewer's grid is never clipped.
- **The columns a viewer asks for are capped too** (`maxColumns` in `TerminalView`), not only its box. A follower's box is released, so without the cap it would report full width and every hand-over would size the PTY wide, then narrow.

## Risks

- A side-by-side tab opened before its first window list, with nothing remembered, is sized to 130 columns once and then widened.
- Switching between a limited tab and a side-by-side one resizes tmux after the switch.

## Alternatives considered

- **Centred:** the main agent would move when Auto adds panes. Left-aligned keeps its place.
- **Clip or CSS scale:** the program would still write 300-column lines.
