# The Layout button cycles the right half, not the window

## Context

The Layout button ran tmux `next-layout` (or the native preset cycle) and marked the window manual, so one click threw away the main-half layout of `decisions/2026/12/15/main-agent-keeps-left-half.md`: the main agent lost its left half and every later pane change left the window alone.

## Decision

On the main window the button keeps the main agent on the left half and steps the arrangement of the other panes through `rows`, `columns` and `grid` (`MainHalfArrangement`, `planMainHalfGrid` in `src/shared/main-half-layout.ts`). A window outside dev3's main-half shape is restored with `rows` first. Inside the shape `chooseCycleArrangement` compares each candidate with what the screen shows (tmux cells, native tree shape), skips one that does not fit the window, and applies the next that differs; with two other panes it alternates rows and columns and with one it does nothing. When the screen is not the remembered arrangement's cut (a resized window, a pending marker), the click re-applies the remembered arrangement; it reports nothing to change only when the screen already matches. `cycleMainHalfLayout` (`src/bun/main-half-layout.ts`) runs in the task's event queue, unzooms, and on tmux first swaps main with the pane at index 0 (a swap hands the focus of the first pane to main even with `-d`, verified on 3.6a, so the focused pane is selected again in a `finally`).

The window is managed again afterwards and the arrangement is remembered (tmux window option `@dev3_main_half_arrangement`; native `arrangement` on the applied or pending baseline, an additive optional field of the coordinator record, so it survives a restart, and a record without it reads as `rows`). Automatic re-cuts after a pane opens or closes, and the pane-run capacity check, use it. Whatever makes the window manual drops it (`markTmuxManual` unsets the option before it sets the marker; the native `manual` marker). The native cut and its baseline go out in one `publishGeometry` write; because the click is the user's it passes `replaceManual`, which the coordinator otherwise refuses against an automatic cut racing a manual resize. When the window is too small, or the active tmux window has no main pane, the old preset cycle runs and marks the window manual. The preset dropdown and the tmux key binding are unchanged.

The native swap actions used to fail, because `publishGeometry` rejected any change of pane order. It now rejects only a different pane set, and the record's pane list follows the tree. The first native pane is therefore no longer `panes[0]` after a swap: the bare task session is bound by the stable id `NATIVE_FIRST_PANE_ID` (`getPanePtyUrl`, `createNativeTaskSession`, `reattachNativeTaskSession`), and the main pane is the id `pane-1`, not a position. Two fallbacks still take the first pane by position: `task-aux-panes.ts` as a split anchor and `task-peek.ts` as a capture target; neither binds a session to it.

## Risks

A swap of main with a pane at index 0 changes which pane sits where inside the right half, since main takes that pane's place in the index order. A code path added later that reads a native pane by position instead of by id breaks after a swap.

## Alternatives considered

A separate button for the right-half arrangement: rejected, the Layout button already promises a different window arrangement on every click. Cycling whole-window presets while the main agent stays left: rejected, the presets put main anywhere.
