# A task's priority badge is its picker, on every surface

## Context
The `P0`–`P4` badge was a picker on the board card, header, sidebar and Table, but static in dialogs (agent completion/cancel/merge asks, the extra-agent request), the Tree and Attention views, Home rows and the archived task view. The user asked for one rule: wherever a priority shows, it can be changed there.

## Decision
`PriorityBadge` gets `onChange` everywhere it renders a real task. Every write goes through `utils/setTaskPriority.ts`; surfaces that hold a task snapshot instead of board state (dialog subject card, launch request) use `hooks/useTaskPriorityEditor.ts`: optimistic value, rollback on failure, follows `taskUpdated`. Rows that are themselves a `<button>` (Attention, Home) move the badge beside the row button (Attention stretches the button over the row with `after:inset-0`) — a button inside a button is invalid. In a dialog the pick writes the task at once and never answers it; only a launch request keeps the pick as part of its answer. A Tree row is a focusable `treeitem`, not a button, so the badge stays inside it with `tabIndex={-1}`: the row remains the one Tab stop and keyboard users re-prioritise from its menu (⇧F10). A locked (streamer-blurred) Home row keeps the badge read-only, like its ✓.

`dialog-keyboard-guard` used to run a dialog's `onEscape` before any overlay layer, so Escape in a picker opened from a confirm answered the confirm ("Not now"). Layers now carry an opening stamp (`overlay-layers.ts`); the guard dismisses the top layer first when it was opened after the dialog.

## Risks
The one static badge left is the `#ref` hover preview (`TaskRefPreviewCard`): it mirrors the card read-only (its rail is `readOnly` too) and disappears when the pointer leaves, which would tear a portalled picker down mid-choice. If that ever must change, the preview needs a "pinned while a popover is open" state first.

## Alternatives considered
Inline `<select>` in rows (breaks the shared picker and keyboard model); keeping dialogs read-only (the user explicitly wants every badge editable); nesting the badge in the row button with `role="button"` spans (invalid nested interactive content, screen readers merge the names).
