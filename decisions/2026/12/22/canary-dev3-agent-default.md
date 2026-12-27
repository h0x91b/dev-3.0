# Canary turns dev3 Agent on without storing it

> Partly superseded on 2026-12-27 by `decisions/2026/12/27/dev3-agent-on-in-every-build.md`: no stored choice now means on in every build. The storage rules and the opt-out file stay.

> Partly superseded on 2026-12-24 by `decisions/2026/12/24/coordinators-start-on-their-setting.md`, for coordinators only: they start on dev3 Agent wherever it is on, the Canary default included. The default agent of ordinary tasks is unchanged.

> Partly superseded on 2026-12-23 by `decisions/2026/12/23/headless-cli-reads-its-baked-channel.md`: headless mode now reports `BUILD_CHANNEL`, not `prod`.

## Context
The user wants dev3's own harness (`experimentalOwnHarness`) on by default in Canary builds only. `~/.dev3.0/settings.json` is shared by every installed build, so a Canary default written there would turn the beta on in stable.

## Investigation
Builds up to v1.68.0 save the toggle as `true` or `false`, but `normalizeSettings` read `false` as unset, so the next load-modify-save dropped it. A missing key can therefore mean "never chose", "turned it off, then something else was saved", or "a build that predates the setting stripped it". Nothing else on disk separates these reliably.

## Decision
- `ownHarnessOn(settings)` in `src/shared/own-harness.ts` is the only reader: the stored boolean, else on exactly when the build's channel is `canary`. Host boot, settings saves, the renderer and the CLI (`ownHarnessEnabledSync`) all use it. The stored key holds only a choice; the default is never written.
- The channel is `BUILD_CHANNEL`, baked by `scripts/generate-build-info.ts --channel=`. Release workflows pass the same input they give Electrobun (`build-channel-wiring.test.ts`). The selected `updateChannel` is not used: it says what to install next, not what is running.
- Both booleans now survive a load. An explicit "off" is also kept in `~/.dev3.0/own-harness-opt-out.json` (`src/shared/own-harness-opt-out.ts`), read only when `settings.json` has no boolean, because an older build still drops `false`.
- The default changes no default agent. `coordinatorDialogDefault` used to preselect dev3 whenever it was offered; it now needs an explicit "on", or a task that is already on dev3.

## Risks
- **An opt-out already lost by an older build is read as "never chose"**, so that user sees dev3 Agent once more in Canary. Turning it off again sticks.
- A dev3 launch default saved earlier (`defaultLaunchAgentId`) applies again once the agent is on. It is the user's own pick and is left alone.
- Moving from Canary to stable without a choice hides dev3 tasks until the switch is turned on. They stay on disk, and Settings shows how many.
- With both channels installed, `~/.dev3.0/bin/dev3` belongs to the build started last, so a stable CLI hides dev3 tasks in direct disk reads when nothing is stored.

## Alternatives considered
- **Write `true` on the first Canary start**: leaks into stable, which the user ruled out.
- **Send the renderer an effective value in the same key**: its whole-snapshot save would store the default on any unrelated change.
- **Read the channel from the bundle's `version.json` or `DEV3_CHANNEL`**: standalone CLI builds have no bundle, headless mode reports `prod`, and the renderer would need an RPC.
- **Treat leftover harness accounts or tasks as a lost opt-out**: they equally follow from a stripped "on", so it would guess.
