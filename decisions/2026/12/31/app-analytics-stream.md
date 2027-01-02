# Separate the app stream, not the property or the desktop identity

## Context

The website and the app shared one web stream. Most app hits had no hostname, and Measurement Protocol cannot supply the automatically collected events behind GA's native acquisition reports.

## Investigation

On 2026-12-31 `/debug/mp/collect` returned `NAME_RESERVED` individually for `first_visit`, `session_start` and `app_update`. For `[page_view, first_visit, heartbeat]` it flagged only index 1; validation is not ingestion and cannot establish which siblings would persist. All 30 replacement and retained event names and both startup pairs passed with synthetic data.

## Decision

Use the `dev3 app` web stream in the same property, stamping every event with the current synthetic screen URL. Count distinct users of `dev3_first_run` or `dev3_session` by event dimension `visit_type` (`new` / `returning`); `dev3_update` records a version change. Sessions retain the renderer's 30-minute gap, so a second browser can start a session, not a new person.

Desktop seeds the private `ga-client-id` file from its existing UUID. If authenticated remote RPC arrives first, the host generates one for all browsers, never taking a browser seed or exposing it in the public HTML shell. Only a newly created ID with no prior desktop markers and a data home absent before startup qualifies for first run. Check consent on the host and again on each send; never use the real browser URL, suppress outgoing referrers and hide old tunnel referrers before site tags run.

## Risks

Failed identity resolution and opt-outs produce no GA hits; a pre-created data directory can undercount first runs. A desktop with an older ID arriving after a remote-first upgrade (or another desktop profile) keeps its history, so that install can count twice. Older releases still use the old stream and historical browser IDs cannot be merged. Custom events do not backfill GA's native new/returning metrics.

## Alternatives considered

Reusing PostHog's actual UUID would both reset GA history and link vendors. The undocumented browser collection endpoint offers no reliable guarantee against IP-derived location; keep timezone-derived country and Measurement Protocol.
