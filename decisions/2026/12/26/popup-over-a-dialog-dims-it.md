# A popup that opens from a dialog dims the dialog, in one shared place

## Context

The account picker inside "Agent wants to start this task" read as part of the dialog. Both are `--surface-overlay`, so only a 1px border told them apart. Every picker inside a dialog had this.

## Decision

- `useLiftOverDialog` marks a portalled panel whose trigger sits in an `aria-modal="true"` dialog. `useOverlayLayer` calls it, so every panel on that stack gets it; `LabelPicker` and `MoveToProjectPicker`, which are not on it, call it themselves.
- `.glass-float[data-over-dialog]` in `index.css` then drops the border, takes `--shadow-popover` and lays `--dim-under-popup` over everything else, as a `100vmax` box-shadow. A shadow needs no element, takes no clicks and fades with the panel.
- A popup drawn inside the dialog's own markup gets the shadow without the dim: the dialog's scroller would clip it.
- A trigger in a non-modal panel or on the page changes nothing: dimming a whole board for a menu would be loud.

## Alternatives considered

- **A fifth surface token above overlay:** in light the overlay is almost white, so there is no step left to take, and in dark a lighter fill hides the row hover.
- **A new recipe for every `glass-float`:** repaints some 70 menus that have no such problem.
- **`body:has([aria-modal])` in CSS:** also catches tooltips and toasts, and is re-evaluated on every change of the board.
