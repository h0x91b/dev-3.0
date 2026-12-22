# Shift+↑/↓ in the dev3 composer belongs to text selection

## Context
Shift+↑/↓ in the dev3 Agent message box stepped the next message's effort (`decisions/2026/12/21/chat-account-switch.md`). It took the field's own way of extending a selection by a line, on every model with effort levels, and the user revoked it.

## Decision
Both bindings (`harness-effort-up`, `harness-effort-down`) are gone from `keymap.ts` with no replacement key. `onKeyDown` in `HarnessComposer.tsx` never handles Shift+↑/↓, also while the suggestion menu is open: there only unshifted arrows move the highlight. Effort stays in the model menu's slider and `/thinking`; plain ↑/↓ (history) and ⌥⇧↑ (edit-last) are unchanged.

## Risks
A user override saved for a removed id stays in `GlobalSettings.keyboardShortcuts`, never rewritten, and matches nothing. `overrideCount` (`keymap.ts`) counts only shortcuts that still exist, so Settings does not report it as changed.

## Alternatives considered
Another combo for effort, or stepping only in an empty box: both rejected by the user, who asked for no replacement.
