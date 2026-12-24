# App Nap stays off for as long as the desktop app runs

## Context
macOS naps a GUI app whose windows are all hidden or covered. dev3 Agent workers, the schedulers and the CLI socket live in that GUI process, so a nap slows all of them. `caffeinate` (`src/bun/caffeinate.ts`) only stops the machine sleeping; it does not affect App Nap.

## Investigation
Measured on macOS 26 with small hidden apps running the bundled Bun binary. After 30-60 seconds the unprotected one fell to scheduler priority 4, a 66 ms CPU loop took up to 21 s and a 250 ms timer fired up to 2.3 s late. The slowdown came and went. An app holding an `NSProcessInfo` activity stayed at priority 28 with normal timings. `NSAppSleepDisabled` in Info.plist did not prevent the nap in the same test.

The real app behaves the same. A build opened through LaunchServices and hidden fell to priority 4 within about 25 s without this change, and stayed at 28 with it.

**Test it with `open`, never with `dev3 dev-server`.** A process started from a terminal does not nap at all, so the dev loop passes with or without the fix. A `caffeinate` child does not prevent the nap either.

**The first option alone was not enough.** The 28 above is not a normal priority: it is the ceiling of a partial nap (`runningboardd` logs `active:N disk:Y cpu:Y`). It lies below the 31 of agents' tests and builds and also overrides the user-interactive priority of `app-js-thread-runs-user-interactive.md`; setting that priority again changes nothing. A live app fell from 46 to 28 this way, two minutes before the Mac slept, so sleep is not the cause. With `NSActivityLatencyCritical` added there is no partial nap.

Two copies of the built app, opened with `open`, hidden from the start, no agent working, side by side:

| | Without latency-critical | With it |
|---|---|---|
| Highest thread priority after 1-5 minutes | 28 | 46 |
| Interrupt wakeups per second, minutes 1-5 | 14.6 | 13.6 |
| CPU, minutes 1-5 | 4.6 ms/s | 3.9 ms/s |
| Energy, minutes 1-5 | 8.5 mW | 7.6 mW |
| Power assertions held | 0 | 0 |

The cost is within noise, so the activity is held all the time instead of only while an agent works. One run, app process only: WebKit helper processes were not measured.

## Decision
`disableAppNap()` in `src/bun/app-nap.ts` begins one `NSActivityUserInitiatedAllowingIdleSystemSleep | NSActivityLatencyCritical` activity from the desktop entry and never ends it. The token is retained, because the activity ends when it is freed. It ends with the process, on quit and on restart. It holds no power assertion, so the Mac sleeps as before. A failure is logged and startup goes on.

## Risks
A hidden, idle dev3 uses somewhat more battery. The renderer is a separate WebKit process, and its own hidden-page timer throttling is unchanged.

## Alternatives considered
- Hold the activity only while a turn runs: timers, scheduled messages and incoming agent messages also need the host between turns.
- `NSAppSleepDisabled` in Info.plist: did not work.
- Move the harness to its own process: a large change, and the schedulers would still nap.
