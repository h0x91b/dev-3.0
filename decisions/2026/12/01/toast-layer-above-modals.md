# Toasts stack between modals and popovers

## Context
The toast stack sat at `z-[55]`, under every modal in the renderer (60–1000): the media viewer (70), artifact viewer (70), confirm host (90), image lightbox (100), keyboard shortcuts (1000). A toast raised from inside the viewer (save, copy, send, the spot-tool hint) was hidden behind it with only its dismiss button peeking out, and a click on that × landed on the surface's backdrop and closed the confirm, viewer or palette instead.

## Investigation
An audit of every z-index in `src/mainview` found loose tiers but no scale. In-page content sits at 0–50 (including several older z-50 dropdowns), the status dock at 55, modals and blocking gates at 60–1000, and hover cards, tooltips, help cards and header flyouts at 1100–1250. Press-to-open menus were split: one family at 9999–10100, and another (`ControlMenu`, `TerminalWindowNav`, `FileExplorer`, `PanelRestoreControl`, plugin slot menus) at 200/201 inside the modal band. A few anchored pickers sat at 60–80 (`MoveToProjectPicker`, the tmux sessions flyout, the elevated exposed-ports menu). Artifact-iframe markup goes up to 2^31-1, but it lives in a separate document. `OpenInPickerModal` was a modal parked in the menu tier (10000). Every modal closes on its own backdrop (`target === currentTarget`), and the toast host is a sibling at the App root.

## Decision
`src/mainview/z-layers.ts` defines the tiers as bands (`Z_LAYER`, `POPOVER_FLOOR`, `MENU_FLOOR`). The toast host takes `Z_LAYER.toast` (1050), above every modal and below every popover and menu, so a flyout, tooltip or menu the user just opened (the toast's own burst tooltip included) is never covered. The 200/201 menus moved to the menu tier (10000/10001). The 60–80 pickers moved to the popover tier (1200, backdrop 1150), still above the bottom sheet they can open from. `OpenInPickerModal` moved to the modal tier. "Clear all" stopped taking focus on press, like the toast's other buttons, so a modal's focus trap keeps focus. `__tests__/z-layers.test.ts` pins three things: every literal z-index sits inside a band, the exact per-file values above the toast layer (both directions), and that no element marked as a menu/tooltip/flyout sits between the dock and the toasts.

## Risks
The older z-50 dropdowns (label, space and status pickers, colour swatches, sibling popover, app menu bar) still open under toasts. That predates this change, and many sit inside stacking contexts where the number alone would not lift them. The scans read literal numbers only, so a computed z-index escapes them, and the menu-marker check relies on `role`/`data-*` attributes within a few lines of the class.

## Alternatives considered
- Toasts at 1300, above popovers: they covered header flyouts and their own burst tooltip.
- Toasts at the very top: they would cover the menu the user is reading.
- Renumbering all ~80 call sites onto tokens: a large churn diff for no behaviour change.
- Rendering toasts inside each modal: duplicates the host and its stacking and overflow logic per surface.
