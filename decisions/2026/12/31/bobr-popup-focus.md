# Return a popup's keyboard to the interrupted Bobr draft

## Context
A pointer press moves focus to a button before the click opens its dialog. The focus trap remembers that button, not the draft, and the button can disappear. Settings replaces the workspace altogether.

## Investigation
In Chromium the model menu and Add Agent handed focus back to a button, while a confirmation left it on the page. Two queued agent requests can commit separately: an immediate return briefly focused the draft between them. The dialog keyboard guard swallowed letters along with accidental answers.

## Decision
Register the shown composer with `utils/popup-focus.ts`. Observe popup presence only after blur, check again at the next frame before returning, and let focus moves to other fields cancel the return. A normal chat entry can restore the last range on remount; a range never requests focus. Use the trap for floating Bobr artifacts too, instead of a second composer lookup in the viewer.

The keyboard guard consumes Enter and records plain characters in the interrupted controlled textarea through its input event, without moving focus behind a dialog. A fresh dialog starts a fresh interval; deliberate navigation ends it. The guard still sees the activity that stops timed launches.

## Risks
A printable key just as a non-text dialog opens is ambiguous. Use the existing short guard interval and exclude text controls, shortcuts and composition. Touch-first devices skip automatic composer return.

## Alternatives considered
Restoring on every window focus or redirecting arbitrary keys on the page steals input from readers and unrelated controls. Per-popup close callbacks miss remote resolutions, replaced requests and disappearing triggers.
