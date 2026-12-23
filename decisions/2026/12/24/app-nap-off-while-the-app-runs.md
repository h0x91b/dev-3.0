# App Nap stays off for as long as the desktop app runs

## Context
macOS naps a GUI app whose windows are all hidden or covered. dev3 Agent workers, the schedulers and the CLI socket live in that GUI process, so a nap slows all of them. `caffeinate` (`src/bun/caffeinate.ts`) only stops the machine sleeping; it does not affect App Nap.

## Investigation
Measured on macOS 26 with small hidden apps running the bundled Bun binary. After 30-60 seconds the unprotected one fell to scheduler priority 4, a 66 ms CPU loop took up to 21 s and a 250 ms timer fired up to 2.3 s late. The slowdown came and went. An app holding an `NSProcessInfo` activity stayed at priority 28 with normal timings. `NSAppSleepDisabled` in Info.plist did not prevent the nap in the same test.

The real app behaves the same. A build opened through LaunchServices and hidden fell to priority 4 within about 25 s without this change, and stayed at 28 with it.

**Test it with `open`, never with `dev3 dev-server`.** A process started from a terminal does not nap at all, so the dev loop passes with or without the fix. A `caffeinate` child does not prevent the nap either.

## Decision
`disableAppNap()` in `src/bun/app-nap.ts` begins one `NSActivityUserInitiatedAllowingIdleSystemSleep` activity from the desktop entry and never ends it. The token is retained, because the activity ends when it is freed. A failure is logged and startup goes on.

## Risks
A hidden, idle dev3 uses somewhat more battery. The renderer is a separate WebKit process, and its own hidden-page timer throttling is unchanged.

## Alternatives considered
- Hold the activity only while a turn runs: timers, scheduled messages and incoming agent messages also need the host between turns.
- `NSAppSleepDisabled` in Info.plist: did not work.
- Move the harness to its own process: a large change, and the schedulers would still nap.
