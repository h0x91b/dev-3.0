# The headless CLI reads its channel from the build, not the environment

## Context
`dev3 update --check` on a stable CLI refused the stable feed as "a different channel's build", even on the same version. Every CLI from v1.46.1 through v1.68.0 does this, and headless background updates never run there.

## Investigation
Headless mode replaces Electrobun's `Updater` with a stub whose `channel()` returned `DEV3_CHANNEL || "prod"`. No feed is called `prod`, so `decideUpdate()` always saw a channel crossing. Its hash escape cannot apply either: the stub reports the short commit, the feed carries the desktop bundle's hash.

## Decision
The stub in `src/bun/electrobun-platform.ts` returns `BUILD_CHANNEL`, which release workflows bake in (`build-channel-wiring.test.ts`). `DEV3_CHANNEL` only names a build with no baked channel, and `unknown` is the last resort: it matches no feed, so self-update refuses. `buildPlan()` puts the build's own channel in the refusal.

## Risks
- **Installed CLIs cannot be fixed from the feed**, because they compare two local values. They need one manual step with no server running: `DEV3_CHANNEL=stable dev3 update`, only on a known stable install. Later builds ignore the variable.
- Headless release builds stop reporting `prod-<version>` to analytics and report the same version string as desktop builds.
- Headless boxes on a release build start updating themselves in quiet windows, as documented, where they were silently stuck.

## Alternatives considered
- **Treat `prod` or an unrecognized channel as stable**: an unlabelled canary or local build would be moved to stable without anyone asking.
- **Compare versions when channels differ**: removes the cross-channel protection.
- **Change the feed**: no manifest field takes part in the failing comparison.
