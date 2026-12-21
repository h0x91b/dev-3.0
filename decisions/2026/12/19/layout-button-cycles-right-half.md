# The Layout button cycles the right half, not the window

## Context

The Layout button ran tmux `next-layout` (or the native preset cycle) and marked the window manual, so one click threw away the main-half layout of `decisions/2026/12/15/main-agent-keeps-left-half.md`: the main agent lost its left half and every later pane change left the window alone.

## Decision

On the main window the button keeps the main agent on the left half and steps the arrangement of the other panes through `rows`, `columns` and `grid` (`MainHalfArrangement`, `planMainHalfGrid` in `src/shared/main-half-layout.ts`). A window that is not in dev3's main-half shape is restored with `rows` first; inside the shape the next arrangement whose cut differs from the current one is applied, so with two other panes it alternates rows and columns and with one it does nothing (`chooseCycleArrangement`). When none differs but the screen is not the current arrangement's cut (a resized window), the click re-applies that arrangement; it reports nothing to change only when the screen already matches. `cycleMainHalfLayout` (`src/bun/main-half-layout.ts`) runs in the task's event queue, unzooms, and on tmux first swaps main with the pane at index 0 (`select-layout` and unzoom do not move focus, but a swap hands the focus of the first pane to main even with `-d`, verified on 3.6a, so the focused pane is selected again afterwards). The window is managed again afterwards and the arrangement is remembered (tmux window option `@dev3_main_half_arrangement`; native `arrangement` on the applied baseline, which `record.ts` writes into the coordinator record as an additive optional field, so it survives a restart and an older record without it reads as `rows`), so automatic re-cuts after a pane opens or closes use it. Whatever makes the window manual drops it (`markTmuxManual`, the native `manual` marker), and a missing value means `rows`. The native cut and its baseline go out in one `publishGeometry` write; because the click is the user's, it passes `byUser` and replaces a `manual` marker, which the coordinator otherwise keeps against an automatic cut racing a manual resize. When the window is too small, or the active tmux window has no main pane, the old preset cycle runs and marks the window manual. The preset dropdown and the tmux key binding are unchanged.

## Risks

The native `pending` marker (a pane joined a zoomed window) is still a bare string, so an arrangement is lost when it replaces the applied baseline: the next automatic re-cut uses `rows`. On tmux the arrangement option is separate and survives `pending`. A swap of main with a pane at index 0 changes which pane sits where inside the right half, since main takes that pane's place in the index order.

## Native swap

`publishGeometry` rejected any change of pane order, so the native swap actions always failed. It now rejects only a different pane set (a missing or extra id). The record's pane list is rebuilt from the tree on every publish, so it follows the new order, and nothing else keys on the order: sessions are bound by pane id, and the main pane is the id `pane-1`, not a position.

## Alternatives considered

A separate button for the right-half arrangement: rejected, the Layout button already promises a different window arrangement on every click. Cycling whole-window presets while the main agent stays left: rejected, the presets put main anywhere.
