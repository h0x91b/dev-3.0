# The host's Option state holds agent dialogs

## Context
On 2026-12-21 two launch dialogs opened 17 s and 30 s after their request while the user held Option to dictate. The page had no live hold at that moment, so the 15 s quiet window (`decisions/2026/12/18/held-key-counts-as-activity.md`) was already over.

## Investigation
The dictation tool listens to the key without consuming it and pastes only after release, so the page should have seen `keydown` and no `keyup`. Why it did not is unproven: a hold may have been dropped (a Cmd `keyup` cleared every hold, a blur cleared them) or never created on the WebKit side. No log recorded holds, so the next incident has to be readable.

## Decision
While at least one unsolicited dialog waits for the user to be quiet, on desktop macOS only, the renderer asks the host every 500 ms whether Option is physically down (`isOptionKeyDown`, `src/bun/modifier-state.ts`, `CGEventSourceFlagsState` on the HID system state, no permission prompt). `src/mainview/host-option-poll.ts` feeds the answer to `noteHostOptionDown` in `user-input-activity.ts`, which keeps a `HostOption` hold: the first press time is kept for the 3 min cap and release restarts the quiet window. Page events never drop it, blur and hidden included. A probe that fails (the native read throws, so the RPC rejects; the host never turns a failed read into `false`) leaves the hold as it was and is logged once; a call that hangs for 1 s is abandoned (its late answer is ignored) and the next tick asks again; when polling stops the hold is dropped without counting as a release; a remote RPC call, a non-macOS host and a framework that cannot load are answered `false`. A dialog does not take a free turn until the first answer arrives (1 s at most). All limits stay: 15 s window, 2 s step, 45 s launch cap, 3 min hold cap.

Also: a Cmd `keyup` now keeps modifier holds whose flag the event still shows down. Option holds (`AltLeft`, `AltRight`, `HostOption`) log one line when they start and one when they end, with a reason, under the `[held-key]` tag in the app log; no other key is logged.

After the release of a page key held at least 1 s (a `keyup`, a Cmd or flag-off drop of a live hold; a tap or a typed letter is shorter, or continuous typing would never let a launch through), or any host-reported Option release (RPC latency makes the sampled hold time unreliable, and typing never involves the host hold) a bounded launch dialog waits the full quiet window from that release: the 2 s step and the 45 s cap do not apply inside it (`msUntilReleaseQuiet` in `user-input-activity.ts`, used by `msUntilTurn`), because dictated text is pasted a few seconds after the key is let go and a dialog opening first swallows it. Without a recent release the step and the cap are as before, and a key still held at the cap does not block it, with one exception: Option held (`AltLeft`, `AltRight` or the host's hold, each younger than the 3 min hold cap) keeps a bounded launch dialog off past the 45 s cap, because a 15-30 s dictation must not be cut by it; other held keys and ordinary activity do not extend the cap. `msUntilTurn` asks again every 500 ms while it holds, so the release starts the 15 s window promptly. Unbounded dialogs already waited the full window after a release.

## Risks
A physically stuck Option (or a probe that always says down) holds dialogs up to the caps. The probe costs one cheap RPC per 500 ms, only while a dialog waits. A remote browser tab never probes: the host keyboard is not its user's.

## Alternatives considered
Polling all the time: needless RPC when nothing waits. Probing only at the moment a dialog would open: misses a hold that began and ended inside the window, and gives no release to restart the quiet window from. A native key-event tap: needs an input-monitoring permission prompt.
