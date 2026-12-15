# The main agent keeps the left half of its window

## Context

Extra agents, reviewers, dev-server viewers, pane runs, the file browser, git panes and shells all split whichever pane they were aimed at. A viewer opened while two reviewers were up left the main agent a quarter of the window, and closing a viewer handed its room to a neighbour so the right side became 249 columns wide. The column planner of `decisions/2026/11/30/extra-agent-column-layout.md` only handled windows holding nothing but agents.

## Decision

In the task's main window (the window of the main agent pane) the main agent keeps the left half at full height and every other pane shares the right half as equal rows. When rows would be shorter than `PANE_SPLIT_MIN_ROWS` the right half is cut into the fewest columns that fix it (each at least `PANE_SPLIT_MIN_COLS` wide); if even the most columns that fit cannot, it uses that many and accepts short rows. Panes fill the columns top to bottom, then left to right, in tmux pane-index order. The layout is a pure function of the window size and the pane list (`src/shared/main-half-layout.ts`).

On tmux it is applied with one `select-layout` of a custom layout string (checksum computed by us). tmux ignores the pane ids inside such a string and deals cells out in pane-index order, so the string lists main first and the others in index order; a window whose main pane is not the lowest index, or that is zoomed, is left alone. On native it is a rebuilt `SplitTree` (`buildMainHalfTree`): root split at 0.5, the right side as `evenChain` columns of vertical `evenChain` rows. The IO side is `src/bun/main-half-layout.ts`: `withMainHalfLayout` wraps every event that opens a pane (`splitTaskPane`, `splitAgentColumnPane`, the dev-server viewer split) and `reapplyMainHalfLayout` follows every event that removes one (`closeAuxPane`, `closeTaskPane`, `handlePaneExited`, the dev-server viewer kill, the native close action). Events of one task run one at a time. Each wake split applies the layout straight after it, like a normal spawn; deferring one final layout made every wake split halve the last pane again until tmux refused.

A split that names no pane lands after the last pane of a managed window the user is looking at, so a new pane is appended at the bottom of the right half instead of right after whatever pane has focus (tmux inserts a new pane after its split target in index order, and index order is the fill order).

A window the user rearranged is left alone. After each apply the layout string is stored in the window option `@dev3_main_half_layout` (native: in memory, per task). Before a pane is added, and after one is removed, the current layout is compared with the stored one: the window is managed when there is no stored value, when only the main pane is left, or when every surviving pane has its stored cell (within 2 cells after a proportional resize) or only grew into the room of panes that left. Anything else (a preset, a dragged divider, a pane split by hand) is manual: new panes are placed by the old local rule (`planLocalAgentSplit` for agents, the caller's own placement for viewers and runs) and removals move nothing, until only the main pane remains.

## Risks

Native has no cell grid, so the window size in cells comes from the main pane's reported size scaled by its share of the tree; it lags right after a layout change, so the grid is cached with the tree dev3 applied and reused while the tree is untouched. The native "last applied tree" is in memory: after an app restart any native layout counts as managed once. A split that names no pane used to land in whichever window the user was looking at; it now lands in the main window when that is the one in view, and elsewhere is unchanged. If the target pane is too small to split, the agent falls back to a local split and the next event re-cuts the window. A window that is not managed never regains the layout until only the main pane is left.

## Alternatives considered

tmux `main-vertical`: rejected. Its `main-pane-width` default gives main 80 columns, it has a single right column, and it takes pane index 0 as main whatever the app calls main. Incremental resizes after each split (the old column planner): rejected, since the viewer reproduction still left main a quarter and every foreign pane had to be special-cased. One final layout after a wake batch: rejected, see Decision.
