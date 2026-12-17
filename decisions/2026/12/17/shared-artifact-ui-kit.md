# One UI kit for dev3 Artifacts and the app

## Context
The dev3 harness GUI had to be built on the same components dev3 Artifacts use, consumed from a shared source rather than copied. The artifact starter's `app.css` is global (bare `button`, `input`, `html`), and `app.js` is a page-wide IIFE that also pulls Choices.js and noUiSlider from a CDN, so neither file could be imported into the app as it was.

## Decision
- **CSS: `app.css` stays the only source.** `/* @dev3-ui-kit:start */ … end */` markers wrap its control layer (buttons, inputs, check/switch, popover, pill, status/dot, card). The `dev3-ui-kit-css` plugin in `vite.config.ts` serves `app.css?dev3-ui-kit` by calling `buildKitCss` (`src/shared/ui-kit/kit-css.ts`). It keeps only the marked regions and scopes every selector to `:where(.dev3-ui)` and its descendants. `:where()` adds no specificity, so the starter's cascade holds and Tailwind utilities still win on layout. A kit region that styles `:root`, `html` or `body` fails the build.
- **Tokens: a map, not a palette.** `src/mainview/ui-kit/bridge.css` points each `--dev3-*` token the kit reads at the app's own token. The kit therefore follows `[data-theme]` and `[data-palette]`. The optional `--dev3-accent-fill` gives the primary button the app's contrast-safe fill; in artifacts it defaults to `--dev3-accent`.
- **JS: the overlay is a module.** Top-layer placement, flip, Escape, outside click and arrow keys live in `src/shared/ui-kit/overlay.js`. `scripts/build-artifact-shell.ts` inlines it into a marked region of `app.js`, and `usePopover` (`src/mainview/ui-kit/`) wraps it for React. Inside the app, Escape in an open menu does not reach the view's own Escape handlers.
- **Visual exception (user decision):** kit-rendered controls keep the Artifact manner, meaning hover lift and border plus shadow, over the `better-ui` rulings in AGENTS.md. The app and artifacts then really share one look.
- **Drift is a test failure:** `uiKitOverlay.test.ts` covers `app.js` against the module. `uiKitCss.test.ts` covers the transform, the bridge's coverage of every kit token, and the presence of every class the harness uses.

## Extensions, later
The kit is neutral on purpose: `.dev3-ui` works on any subtree, and the React wrappers live outside `harness/`. Exposing it to extensions means three things:
- adding `dev3/ui-kit` to the extension import map, so it resolves to the same `usePopover` module instance (one overlay kit per window);
- documenting `.dev3-ui` plus the kit class names as part of the extension API, which bumps `EXTENSION_API_VERSION` on any breaking change;
- optionally offering `ctx.ui.popover(trigger, panel)` for non-React extensions.

The stylesheet is already global in the app, so extensions need no CSS loading.

## Risks
- An `app.css` edit inside a region now changes the app too. That is the goal, but a report-only tweak belongs outside the markers.
- The viewer's `ARTIFACT_THEME_CONTRACT` palette (`src/bun/shared-artifacts.ts`) still differs from `app.css`; tracked separately.
- The Launch dialog and Settings still pick models with the app `Select`, so the same choice looks different there until they move to the kit.

## Alternatives considered
- **Moving the controls into a new shared stylesheet that `app.css` imports:** rejected. The starter must ship a complete `app.css`, and every artifact edit would become a two-file edit.
- **Embedding the artifact viewer:** ruled out by the brief.
- **Rewriting the controls as React components:** rejected because it is a copy, which the brief does not count as reuse.
