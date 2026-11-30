# Extra agents live in columns right of the main pane

## Context

"+ Agent" split the focused pane, and wake split-and-tiled after each pane, so the layout depended on focus and differed between spawn and wake. Panes got narrow after a few agents. Other dev3 panes (pane runs, dev servers, shells) can share the window, so a layout that resizes everything is unsafe.

## Decision

One function, `splitAgentColumnPane` (`src/bun/agent-column.ts`, planner in `src/shared/agent-column-plan.ts`), serves spawn and wake. Anchors are explicit pane ids from `sessionState` (main = panes[0], column = the rest), never focus, and wake no longer runs `select-layout tiled`. The first extra splits the main pane 50%; later ones split the bottom pane of the last column and the rows are re-cut equally; when rows would drop below `PANE_SPLIT_MIN_ROWS`, a new full-height column opens with `split-window -h -f -l <final width>` (without `-l` tmux halves the window and the later resizes crush the old column), then the borders are moved in an order that never takes a pane below its final width.

That managed mode applies only when the main pane's window (tmux) or the tree (native) holds nothing but the main pane and live extra agents, and the tmux window is not zoomed. In any other window the split is local: no resize, no `-f`; the first extra halves the main pane and later ones halve the last column pane in the given order. Native keeps a single column, because a second one needs reshaping the SplitTree, which has no existing operation.

## Risks

A window with any other pane never gets equal rows or a second column; panes just halve until tmux refuses. A small window at wake time can squeeze where a later spawn would open a column. Equalizing relies on the column panes being contiguous, which managed mode guarantees.

## Alternatives considered

Resizing around foreign panes: rejected, since every tried shape shrank a pane-run or file-browser pane. `select-layout tiled` or `main-vertical`: rejected, it rewrites main's width and all other panes. Native overflow by wrapping the agent subtree in a horizontal split: deferred until the split tree supports it.
