# The terminal line limit is left-aligned and released for side-by-side panes

## Context

On a very wide screen the task terminal ran past 300 columns. The fix narrows the terminal's box, so the PTY gets fewer columns and the program re-wraps; nothing is clipped.

## Decision

- **130 columns, left-aligned** (`src/mainview/terminal-width.ts`).
- **Any left-right split in any tab of the task releases the limit for every tab**, zoomed or not. tmux draws all panes on one canvas, so the limit cannot apply per pane, and zooming must never make a pane narrower. tmux reports this from `window_layout`, which ignores zoom. Up to tmux 3.7 a left-right split is `{...}` there; tmux 3.8 prints JSON, where it is a `"t":"h"` node.
- **Per task, not per active tab**: all windows of a session share one tmux size, and a hidden window takes a new size only when selected. A per-tab limit laid the split tab out at 130 columns on every switch and widened it again. On tmux 3.6a two columns recover from that, but nested ones do not: `160 | {39,39,79} / 159` became `160 | {96,1,60} / 159`.
- **A foreign grid releases it too** (native observer, tmux sized elsewhere), so another viewer's grid is never clipped.
- **The columns a viewer asks for are capped too** (`maxColumns` in `TerminalView`), not only its box. A follower's box is released, so without the cap it would report full width and every hand-over would size the PTY wide, then narrow.

## Risks

- A side-by-side tab opened before its first window list, with nothing remembered, is sized to 130 columns once and then widened. Nested columns may not recover from that.
- A single-pane tab is also full width while another tab of the task has panes side by side.

## Alternatives considered

- **Centred:** the main agent would move when Auto adds panes. Left-aligned keeps its place.
- **Clip or CSS scale:** the program would still write 300-column lines.
