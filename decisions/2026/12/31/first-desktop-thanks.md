# A first desktop launch may open the thank-you page once

## Context

The website can count a download click but not whether somebody opened the app. App analytics deliberately has a different identity from the website. Updates, including upgrades from releases without a marker, must never open the page.

## Decision

Only a stable or Canary desktop process that saw an absent data root before logging may claim the launch. `src/bun/paths.ts` checks the entry itself, including dangling links; `src/bun/thanks-page.ts` exclusively creates and syncs `thanks-page-claimed` before dispatch. This is a one-way claim, not a pending job. The desktop checks telemetry consent before claiming and again at the first live renderer, before asking the OS to open the page.

The URL carries only `from=app` and a fixed OS label. `docs/site-analytics.js` removes the parameters from history before loading the website's GA tag, so reloading does not send another install event. No app ID, tracking callback or new linking cookie is involved. The global `site_version` identifies the home design, not the app release; change it when replacing the home page.

## Risks

Opening the default browser can move focus. A pre-existing empty root, an early exit, blocked analytics or a browser failure can lose a visit; a different browser cannot match the download. Removing the entire data root removes all evidence, and a manually reconstructed URL can mimic a visit. Verify the Pages deployment before releasing a desktop build that opens the URL.

## Alternatives considered

A missing marker alone would treat every upgrade as a new install. Waiting for the first task would count activation rather than first launch, and the system opener cannot reliably open a background tab. Retrying on a later launch risks interrupting an existing user.
