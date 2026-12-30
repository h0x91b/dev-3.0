# Count installs, not development browsers

## Context

A fresh QA browser generated a new GA identity. The source build uses `vite build` and an empty `BUILD_CHANNEL`, not necessarily `dev`; release jobs bake `stable` or `canary` into both bundles.

## Decision

Default both source and dev to off, even without a preload. An explicit null host verdict permits a deliberate `DEV3_TELEMETRY=on` in development, after checking opt-outs. In releases, silence QA scopes, temporary homes and launches marked by the harness. Apply the same verdict to automatic update checks, not user-requested updates.

## Risks

Third-party terminal agents can look exactly like people, and arbitrary private homes need not live under a temporary directory. Set `DEV3_TELEMETRY=off` explicitly in packaged checks, even when they also have a recognizable marker.

## Alternatives considered

A task id would silence people launching their installed app in a task terminal. A custom `DEV3_HOME` can be a permanent server, not a throwaway install.
