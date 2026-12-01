# Toasts stack above modals, below anchored menus

## Context
The toast stack sat at `z-[55]`, under every modal in the renderer (60–1000): the media viewer (70), artifact viewer (70), confirm host (90), image lightbox (100), keyboard shortcuts (1000). A toast raised from inside the viewer (save, copy, send, the spot-tool hint) was hidden behind it with only its dismiss button peeking out.

## Investigation
An audit of every z-index in `src/mainview` found loose tiers but no scale: in-page content 0–50, the status dock 55, modals 60–1000, hover cards/tooltips/help cards 1100–1250, anchored menus and dropdowns 9999–10100, plus artifact-iframe markup at 2^31-1 (a separate document). `OpenInPickerModal` was the one modal parked in the menu tier (10000). Every modal closes on its own backdrop (`target === currentTarget`) and the toast host is a sibling at the App root, so a toast click cannot reach a modal's click-outside; the toast's dismiss, action and link buttons already `preventDefault` on mousedown so focus stays in the modal's `useFocusTrap`, except "Clear all".

## Decision
`src/mainview/z-layers.ts` documents the tiers as bands (`Z_LAYER`), and the toast host takes `Z_LAYER.toast` (1300) through its inline style: above every modal and popover, below the press-to-open menu tier, which closes on the next press anyway. `OpenInPickerModal` moves to the modal tier (1000); "Clear all" stops taking focus on press. `__tests__/z-layers.test.ts` scans the renderer and fails when anything outside an explicit menu allowlist reaches the toast layer; `toast.test.tsx` pins that dismissing over a modal neither closes it nor moves its focus.

## Risks
A toast in the top-right corner can now cover a modal's corner controls or a pinned help card for its few seconds; it is dismissable and swipeable. The scan reads literal numbers only, so a computed z-index escapes it.

## Alternatives considered
Renumbering all ~80 call sites onto tokens: a large churn diff for no behaviour change, left for when a tier actually moves. Toasts at the very top (above menus): a toast would cover the menu the user is reading. Rendering toasts inside each modal: duplicates the host and its stacking/overflow logic per surface.
