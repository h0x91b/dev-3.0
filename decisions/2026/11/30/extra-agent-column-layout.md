> Superseded on 2026-12-15 by `decisions/2026/12/15/main-agent-keeps-left-half.md`: the whole main window is now re-cut by one `select-layout` (main on the left half, every other pane as even rows in the right half), replacing the column planner and the border-by-border resizes described here.

# Extra agents live in columns right of the main pane

## Context

"+ Agent" split the focused pane, and wake split-and-tiled after each pane, so the layout depended on focus and differed between spawn and wake. Panes got narrow after a few agents. Other dev3 panes (pane runs, dev servers, shells) can share the window, so a layout that resizes everything is unsafe.

## Decision

One function, `splitAgentColumnPane` (`src/bun/extra-agent-split.ts`, planner in `src/shared/local-agent-split.ts`), serves spawn and wake. Anchors are explicit pane ids from `sessionState` (main = the `mainPaneEntry` entry on spawn and none once the main agent has left, the session's first pane on wake; column = the rest), never focus, and wake no longer runs `select-layout tiled`. The first extra splits the main pane 50%; later ones split the bottom pane of the last column and the rows are re-cut equally; when rows would drop below `PANE_SPLIT_MIN_ROWS`, a new full-height column opens with `split-window -h -f -l <final width>` (without `-l` tmux halves the window and the later resizes crush the old column), then the borders are moved in an order that never takes a pane below its final width. Main keeps its own width (a widened main stays widened); it shrinks only as far as every column, old and new, keeps `PANE_SPLIT_MIN_COLS`, and if even that does not fit no column opens and the layout stays as it is.

That managed mode applies only to the exact shape the resizes can handle, verified before splitting. Every physical pane of the window counts, dead ones included (a `remain-on-exit` pane still takes space), and only the main pane and live extra agents may be there; the tmux window must not be zoomed. On tmux the geometry must be main full height at the left edge, then agent columns edge to edge, each column one width and stacked without a gap to the window's bottom. On native the same check runs on the tree rects, plus each column pane's split must be a vertical chain holding exactly the panes below it, which a Main vertical preset breaks. Anything else is local: no resize, no `-f`; the first extra halves the main pane, later ones halve the biggest agent pane by the `dev3 pane run` rule (`planAuxiliarySplit`), or the closest refused option of that rule when nothing fits the minimum. A managed stack that is squeezed (rows below the minimum, no column fits) takes the same local path instead of halving the bottom row again. Native keeps a single column, because a second one needs reshaping the SplitTree, which has no existing operation.

## Risks

A window with any other pane, or a preset layout, never gets equal rows or a second column; panes just halve until tmux refuses. A dead native agent pane also forces local mode, because only live agents are known to the column. Wake grows a fresh detached window (tmux's 80x24 default) to the default terminal size (`DEFAULT_PTY_SIZE`, the size the attached client is created with) before splitting and drops the manual window size afterwards; if tmux refuses, the layout is planned on the small window and degrades to local splits.

## Alternatives considered

Resizing around foreign panes: rejected, since every tried shape shrank a pane-run or file-browser pane. `select-layout tiled` or `main-vertical`: rejected, it rewrites main's width and all other panes. Native overflow by wrapping the agent subtree in a horizontal split: deferred until the split tree supports it.
