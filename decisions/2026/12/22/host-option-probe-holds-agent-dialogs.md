# The host's Option state holds agent dialogs

## Context
On 2026-12-21 two launch dialogs opened 17 s and 30 s after their request while the user held Option to dictate. The page had no live hold at that moment, so the 15 s quiet window (`decisions/2026/12/18/held-key-counts-as-activity.md`) was already over.

## Investigation
The dictation tool listens to the key without consuming it and pastes only after release, so the page should have seen `keydown` and no `keyup`. Why it did not is unproven: a hold may have been dropped (a Cmd `keyup` cleared every hold, a blur clears them) or never created on the WebKit side. No log recorded holds, so the next incident has to be readable.

## Decision
While at least one unsolicited dialog waits for a turn, on desktop macOS only, the renderer asks the host every 500 ms whether Option is physically down (`isOptionKeyDown`, `src/bun/modifier-state.ts`, `CGEventSourceFlagsState` on the HID system state, no permission prompt). `src/mainview/host-option-poll.ts` feeds the answer to `noteHostOptionDown` in `user-input-activity.ts`, which keeps a `HostOption` hold: the first press time is kept for the 3 min cap, release restarts the quiet window, blur clears it and the next poll adds it back. Page events never drop it. A dialog does not take a free turn until the first answer arrives (1 s at most). All limits stay: 15 s window, 2 s step, 45 s launch cap, 3 min hold cap.

Also: a Cmd `keyup` now keeps modifier holds whose flag the event still shows down. Modifier holds and the host hold log one line when they start and one when they end, with a reason, under the `[held-key]` tag in the app log; ordinary keys are never logged.

## Risks
A physically stuck Option (or a probe that always says down) holds dialogs up to the caps. The probe costs one cheap RPC per 500 ms, only while a dialog waits. A remote browser tab never probes: the host keyboard is not its user's.

## Alternatives considered
Polling all the time: needless RPC when nothing waits. Probing only at the moment a dialog would open: misses a hold that began and ended inside the window, and gives no release to restart the quiet window from. A native key-event tap: needs an input-monitoring permission prompt.
