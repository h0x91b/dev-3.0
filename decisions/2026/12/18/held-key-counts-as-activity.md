# A key held down counts as user activity

## Context
Dictating by holding Option sends one `keydown` and no repeat, so after 15 s of "no typing" agent dialogs opened under the user's hands (`decisions/2026/12/14/hold-unsolicited-dialogs-until-idle.md`).

## Decision
`src/mainview/user-input-activity.ts` tracks keys pressed as work (by `KeyboardEvent.code`, outside agent-request dialogs, no repeats, no lock keys). While any is held, `msUntilQuiet` returns the full window; a release restarts it. Any key counts, not only Option. A fresh press always restarts the age of its key, and a non-modifier key pressed under Cmd is not held at all: a chord is a shortcut and macOS sends no `keyup` for it.

A lost `keyup` must never hold dialogs for good, so a hold is dropped on window blur, on the page becoming hidden, when Cmd is released (macOS sends no `keyup` for keys pressed under it), when a later event shows a modifier flag is off, and after `HELD_KEY_MAX_MS` (3 min). The Cmd release and the flag-off inference stamp a release like a real `keyup`, so the quiet window restarts from them. `noteAgentRequestInput` also takes back the hold an event it reclaims created or refreshed.

`msUntilQuiet` is the one idle rule: `msUntilUserIdle` calls it with the 15 s window, and the update auto-restart countdown (`GlobalHeader.tsx`) with 30 s, counting answers to agent dialogs as activity. Each tick sets the countdown to `max(prev - 1, quiet seconds)`, and at 0 the quiet window is checked once more before restarting (the restart context can resolve late). A floor rather than a pause keeps the number on screen the real time left, and the restart is never sooner than 30 s after the last input.

## Risks
A key held for a long time (a game, a stuck key) holds dialogs up to 3 min; the CLI's own wait (10 min) still outlasts that. A hold the page never hears about (focus in another app) is cleared by blur only if the window loses focus. Input inside an artifact frame arrives as a throttled generic signal with no `keyup`, so a key held in an artifact frame is not tracked (deferred).

## Alternatives considered
Option only: any key is covered at no extra cost. A host probe of the modifier state (`CGEventSourceFlagsState`): needed only if a dictation tool swallows the key before the page sees it; not needed now.
