# One UI kit for dev3 Artifacts and the app

## Context
The dev3 harness GUI had to be built on the same components dev3 Artifacts use, consumed from a shared source rather than copied. The artifact starter's `app.css` is global (bare `button`, `input`, `html`), and `app.js` is a page-wide IIFE that also pulls Choices.js and noUiSlider from a CDN, so neither file could be imported into the app as it was.

## Decision
- **CSS: `app.css` stays the only source.** `/* @dev3-ui-kit:start */ … end */` markers wrap its control layer (buttons and `a.button`, inputs, check/switch, popover, pill, status/dot, card). The app imports `virtual:dev3-ui-kit.css`, which only the plugin in `src/shared/ui-kit/vite-plugin.ts` resolves, so a missing plugin fails the build instead of serving the raw starter. `buildKitCss` (`src/shared/ui-kit/kit-css.ts`) keeps the marked regions and scopes every selector to `:where(.dev3-ui)`, the element itself or anything inside it. It refuses rules on `:root`/`html`/`body` or `[data-theme]`, and any at-rule outside a short allowlist, so a region cannot leak a global rule. `:where()` adds no specificity, so the starter's own cascade holds. Against Tailwind, only the bare-element kit rules lose: a kit rule with a class or pseudo-class (`.option-group legend`, `button.primary`) loads later and wins over a utility of equal specificity, so override those with a more specific selector, not a utility.
- **Tokens: a map, not a palette.** `src/mainview/ui-kit/bridge.css` points each `--dev3-*` token the kit reads at the app's own token, so the kit follows `[data-theme]` and `[data-palette]`. Text tokens map to the app's inks (`--success-strong`, `--warning-strong`, `--danger-strong`, `--accent-emphasis` through the optional `--dev3-accent-ink`), never to its fills. A contrast test holds every status-coloured kit text at 4.5:1 in dark, light and beige at its default depth. Beige surfaces are rewritten at runtime by the Depth slider (`src/shared/beige-palette.ts`), and at full depth success and danger text drop below 4.5:1, the same limit the app's own `-strong` text has there. The optional `--dev3-accent-fill` gives primary buttons, checked boxes and switches the app's contrast-safe fill. In artifacts both optional tokens default to `--dev3-accent`.
- **JS: the overlay is a module.** Top-layer placement, flip, Escape, outside click, focus leaving and arrow keys live in `src/shared/ui-kit/overlay.js`. `scripts/build-artifact-shell.ts` inlines it into a marked region of `app.js`, and `usePopover` (`src/mainview/ui-kit/`) wraps it for React. Inside the app, Escape in an open menu does not reach the view's own Escape handlers.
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
