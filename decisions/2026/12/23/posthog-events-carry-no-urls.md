# PostHog events carry no URLs

Corrects `decisions/2026/08/25/runtime-telemetry-opt-out.md`, which took `mask_all_text` and
`mask_all_element_attributes` for full coverage of autocapture.

## Context

posthog-js 1.407.2 was run with our exact configuration in headless Chromium, network denied and every request
answered by a fixture. With both masking options on, one click on a link sent its full `href`, query and fragment
included:

- in `$external_click_url`, when the host differs from the page's;
- in `$elements_chain` (or `$elements[].attr__href`), for **any** link: internal file links and `mailto:` too.

The SDK reads `href` in `autocapturePropertiesForElement`, after and apart from the masked attribute loop.
`element_attribute_ignorelist` does not stop it either.

The same run showed the page's own address (`?project=<id>`) in every event and in the `person_properties` of
`/flags`. With the server-side switches on, exception text, heatmaps (keyed by address), web vitals and console logs
carried addresses as well.

## Decision

- **`before_send: scrubCapturedEvent`** (`src/mainview/posthog-privacy.ts`) removes address-bearing keys, the `href`
  inside `$elements_chain`, and the page title, and passes every other string through `redactPaths()`. Every
  `capture()` goes through it, whichever SDK feature called it. A chain of unknown shape is dropped whole.
- **What skips `before_send` is closed in the config.** Console logs: `logs.beforeSend` returns null, because the SDK
  has no client switch that outranks the server's. `/flags`: `save_referrer` and `save_campaign_params` are off, and
  `loaded` deletes the first-page address that older versions stored.
- **Heatmaps, product tours and conversations are pinned off**, like session recording and surveys: the server could
  turn them on, and a heatmap means nothing without its address.
- **`redactPaths()` keeps nothing of a web address** except the file name of our own script. It used to keep the last
  segment, query included.

## Risks

- PostHog's page-address reports, entry-page and referrer breakdowns are empty from now on. GA4 has the screen names.
- An SDK upgrade can add a key or a request that skips `before_send`. `posthog-click-privacy.test.ts` drives the real
  SDK and reads every request, so a leak on click, page view or `/flags` fails it. A new server-switched channel does not.
- Events already sent are not affected by this change.

## Alternatives considered

- **`autocapture: false`:** also stops this leak, but not the page address, and loses the rage-click signal kept on purpose.
- **`ph-no-capture` on links:** every new link has to remember it, and it drops the click itself.
- **Delete `$external_click_url` only:** `$elements_chain` still carries the same address.
