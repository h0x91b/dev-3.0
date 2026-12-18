# A key held down counts as user activity

## Context
Dictating by holding Option sends one `keydown` and no repeat, so after 15 s of "no typing" agent dialogs opened under the user's hands (`decisions/2026/12/14/hold-unsolicited-dialogs-until-idle.md`).

## Decision
`src/mainview/user-input-activity.ts` tracks keys pressed as work (by `KeyboardEvent.code`, outside agent-request dialogs, no repeats, no lock keys). While any is held, `keyHeldAsWork()` is true and `msUntilUserIdle` returns the full window; a release restarts the 15 s window. Any key counts, not only Option.

A lost `keyup` must never hold dialogs for good, so a hold is dropped on window blur, on the page becoming hidden, when Cmd is released (macOS sends no `keyup` for keys pressed under it), when a later event shows a modifier flag is off, and after `HELD_KEY_MAX_MS` (3 min). `noteAgentRequestInput` also takes back the hold of an event it reclaims.

The update auto-restart countdown (`GlobalHeader.tsx`) uses the same activity with a 30 s window: each tick sets it to `max(prev - 1, secondsUntilUpdateQuiet())` (`src/mainview/update-restart-quiet.ts`; deliberate input, artifact input, held key; not pointer movement or scrolling). A floor rather than a pause keeps the number on screen the real time left, and the restart comes at most 30 s after the last input.

## Risks
A key held for a long time (a game, a stuck key) holds dialogs up to 3 min; the CLI's own wait (10 min) still outlasts that. A hold the page never hears about (focus in another app) is cleared by blur only if the window loses focus.

## Alternatives considered
Option only: Sandro chose any key. A host probe of the modifier state (`CGEventSourceFlagsState`): needed only if a dictation tool swallows the key before the page sees it; not needed now.
