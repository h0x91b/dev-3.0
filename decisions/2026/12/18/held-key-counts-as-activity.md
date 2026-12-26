> Extended on 2026-12-22 by `decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md`: the host's Option state now also holds dialogs (and survives blur), a Cmd release keeps a modifier whose flag is still down, and a launch dialog stays closed past its 45 s cap while Option is held, until its 9 min bound from arrival.

# A key held down counts as user activity

## Context
Dictating by holding Option sends one `keydown` and no repeat, so after 15 s of "no typing" agent dialogs opened under the user's hands (`decisions/2026/12/14/hold-unsolicited-dialogs-until-idle.md`).

## Decision
`src/mainview/user-input-activity.ts` tracks keys pressed as work (by `KeyboardEvent.code`, outside agent-request dialogs, no repeats, no lock keys). While any is held, `msUntilQuiet` returns the full window; a release restarts it. Any key counts, not only Option. A fresh press always restarts the age of its key, and a non-modifier key pressed under Cmd is not held at all: a chord is a shortcut and macOS sends no `keyup` for it.

A lost `keyup` must never hold dialogs for good, so a hold is dropped on window blur, on the page becoming hidden, when Cmd is released (macOS sends no `keyup` for keys pressed under it; a modifier the Cmd `keyup` still shows down stays held), when a later browser event (`isTrusted`; the terminal re-dispatches touch scrolls) shows a modifier flag is off, and after the hold's cap: `HELD_KEY_MAX_MS` (3 min), or 10 min for Option holds (page and host). The Cmd release and the flag-off inference stamp a release like a real `keyup`, so the quiet window restarts from them; blur and hidden do not, because a user who left the window may get the dialog at once. `noteAgentRequestInput` also takes back the hold an event it reclaims created or refreshed.

`msUntilQuiet` is the one idle rule: `msUntilUserIdle` calls it with the 15 s window, the bounded launch wait (`msUntilTurn`, `decisions/2026/12/20/bound-launch-dialog-quiet-wait.md`) with its 15 s and 2 s steps, and the update auto-restart countdown (`GlobalHeader.tsx`) with 30 s, counting answers to agent dialogs as activity. Each tick sets a running countdown to `max(prev - 1, quiet seconds)`; one that reached 0 stays there, since a headless or unknown restart context never restarts on its own and the button only waits. At 0 the quiet window is checked once more before restarting (the restart context can resolve late). A floor rather than a pause keeps the number on screen the real time left, and the automatic restart starts only after 30 s without input.

## Risks
A key held for a long time (a game, a stuck key) holds dialogs up to 3 min, an Option hold up to 10 min; a launch dialog only up to its 45 s cap under any other key, but under Option up to the 9 min bound of a launch wait (`decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md`), which ends before the CLI's own 10 min wait; the other dialogs, with no such bound, can outlast the CLI's wait under a stuck Option. A `keyup` lost after focus leaves the page is covered by the blur clear. Input inside an artifact frame arrives as a throttled generic signal with no `keyup`, so a key held in an artifact frame is not tracked (deferred).

## Alternatives considered
Option only: any key is covered at no extra cost. A host probe of the modifier state (`CGEventSourceFlagsState`): first judged not needed, then added for a hold the page did not see (`decisions/2026/12/22/host-option-probe-holds-agent-dialogs.md`).
