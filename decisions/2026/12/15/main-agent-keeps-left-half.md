# The main agent keeps the left half of its window

## Context

Extra agents, reviewers, dev-server viewers, pane runs, the file browser, git panes and shells all split whichever pane they were aimed at. A viewer opened while two reviewers were up left the main agent a quarter of the window, and closing a viewer handed its room to a neighbour so the right side became 249 columns wide. The column planner of `decisions/2026/11/30/extra-agent-column-layout.md` only handled windows holding nothing but agents.

## Investigation

tmux ignores the pane ids inside a custom layout string and deals cells out in pane-index order (verified on 3.6a), and a new pane is inserted after its split target in index order; so main has to be the lowest index and a new pane splits the last one. `select-layout` does not move focus. A zoomed window reports its unzoomed `window_layout`. On a window width change tmux hands the whole delta to one column, so after a resize cells cannot be compared and the topology (nesting, orientation, pane order, closed panes collapsed) is compared instead. Deferring one final layout after a wake batch made every wake split halve the last pane again until tmux refused, so each wake split applies the layout straight after it.

## Decision

In the task's main window the main agent keeps the left half at full height and every other pane shares the right half as equal rows, in the fewest columns that keep each row at least `PANE_SPLIT_MIN_ROWS` tall and each column `PANE_SPLIT_MIN_COLS` wide (a pure plan, `src/shared/main-half-layout.ts`). tmux gets one `select-layout` with a custom layout string and native a rebuilt `SplitTree`; every event that opens a pane (`withMainHalfLayout`) or closes one (`reapplyMainHalfLayout`, which runs the close itself) re-cuts the window, one event per task at a time, and a new pane without a named target is appended after the last pane. The layout dev3 applied is remembered (tmux window option `@dev3_main_half_layout`, native in memory per task): a window with more than one pane and no remembered layout, or whose panes no longer match it, is manual, that is remembered as `manual`, and nothing re-cuts it until only the main pane is left. A pane opened while the window is zoomed, or one the plan cannot fit, leaves a `pending` marker that the next event turns into a re-cut (never over `manual`).

## Risks

Native has no cell grid, so the window size comes from the main pane's reported size scaled by its share of the tree; it lags after a layout change, so the grid is cached with the applied tree and reused while the main pane reports the same size. The native memory is in process: after an app restart a native window with several panes counts as manual until only the main pane is left. The setup and startup wrapper splits inside the agent pane create a second pane without going through the layout, so such a window is manual too. A split that names no pane used to land in whichever window the user was looking at; it now lands in the main window when that is the one in view. If the target pane is too small to split, the agent falls back to a local split. A pane killed from inside tmux (prefix + x) fires no pane-exited: a session-scope `after-kill-pane` hook, installed next to the pane-exited hook, posts to `/pane-killed` and the window is re-cut (the hook formats are empty, so the session name is baked into the command; tmux resolves the hook from the session that issued the kill, so a `kill-pane` typed in another session's shell is not seen until the next pane event). A native pane that dies on its own, with no agent-exit event, is re-cut at the next pane event too.

## Alternatives considered

tmux `main-vertical`: rejected. Its `main-pane-width` default gives main 80 columns, it has a single right column, and it takes pane index 0 as main whatever the app calls main. Incremental resizes after each split (the old column planner): rejected, since the viewer reproduction still left main a quarter and every foreign pane had to be special-cased. One final layout after a wake batch: rejected, see Decision.
