# Telemetry and egress

Read before adding or changing a telemetry channel, event, property, vendor SDK option or notification transport. The two rules in `AGENTS.md` are not negotiable: a change that cannot meet both does not ship.

**Rule 1, anonymous.** Never sent: project names, repo and worktree paths, task titles, branch names, prompts, diffs, file contents, terminal output, agent output, the user's name or email. Not as an event property, not inside an error string, not in a URL, not harvested by a vendor SDK. May be sent: a random per-install id and coarse facts about the app (version, OS, screen name, agent preset, a duration).

**Rule 2, opt-out.** One switch turns off every channel. Nothing stays alive "just for crashes", "just for feature flags" or "just for the updater". A gate that works only when you rebuild from source is not an opt-out: that bug shipped once, when `VITE_TELEMETRY` was constant-folded to always-on in a release.

| Requirement | In practice |
|---|---|
| One gate, asked at send time | `telemetryEnabled()` (`src/mainview/telemetry.ts`) is the only authority. No channel bypasses it, and its answer is never cached past a toggle |
| The verdict arrives before page scripts | The host resolves it (`src/shared/telemetry-consent.ts`) and injects it into the HTML shell (`src/bun/analytics-identity.ts`): posthog-js initializes at module import, so an RPC round trip is too late |
| Free-form strings are redacted | Error messages and stack lines pass through `redactPaths()` (`src/shared/redact-paths.ts`) before they reach a vendor. The local log file keeps the untouched text |
| Vendor auto-capture ships masked | `mask_all_text` and `mask_all_element_attributes` are on. A channel that captures visible text or DOM attributes (session replay, copy capture, heatmaps, surveys) gets the same treatment or stays off |
| No URL reaches PostHog | Masking does not cover it: posthog-js sends a clicked link's full `href` in `$external_click_url` and `$elements_chain`, and the page's own address with every event. `scrubCapturedEvent()` (`src/mainview/posthog-privacy.ts`, wired as `before_send`) removes both. Console logs and `/flags` requests skip `before_send`, so `posthog.ts` closes them separately (`decisions/2026/12/23/posthog-events-carry-no-urls.md`). `posthog-click-privacy.test.ts` reads the bytes the real SDK sends |
| An opted-out install hands over no identity | No distinct id in the HTML shell: the remote server serves that shell to an unauthenticated browser |
| Env opt-outs are additive | `DEV3_TELEMETRY=off` and `DO_NOT_TRACK=1` each suffice alone. Neither may be the *only* way out: the in-app toggle must always work too |
| Counts are bucketed on the host | A raw project or task count, or install age, is a near-unique fingerprint. `src/shared/telemetry-profile.ts` owns the buckets; `src/bun/telemetry-profile.ts` is the only reader of the boards and returns bucket strings, never numbers |
| Activity is a daily aggregate | Questions and messages are counted in day files by fixed words (`src/shared/attention-report.ts`), never sent one by one. The host turns a finished day into buckets, hands it out once and deletes it; nothing is counted while telemetry is off (`src/bun/attention-counts.ts`, `decisions/2026/12/27/attention-is-counted-per-day.md`) |
| Location is derived locally | Country comes from the timezone and a baked-in table (`src/shared/timezone-country.ts`), sent as `user_location.country_id`. No IP lookup, no geolocation service, no city or region (`decisions/2026/08/27/drop-ip-override-geolocation.md`) |
| No identifier in `page_location` | GA4 derives Page path from it, so an id there leaks and makes one row per project. The path names the screen |
| No free text, no stable id of the user's things | An agent is sent as `agentTelemetryId()` (`src/shared/telemetry-agent.ts`): its built-in id or `custom`, never its name, which the user types for a built-in agent too. No project, task or column id goes into an event: it identifies one project for good; a custom column is `custom` |

**Adding anything?** State which of the two rules is at risk and how the change meets it, and cover it with a test that fails when the protection is removed. A comment claiming a field is masked is not evidence.

## Local checks

Source (empty channel) and `dev` builds are silent unless started with `DEV3_TELEMETRY=on`, which never overrides an opt-out. Stable and Canary also stay silent in QA scopes, with a temporary HOME or when launched by the built-in agent. For **every packaged check** set `DEV3_TELEMETRY=off` on the launched process: other agents may look like an ordinary task terminal, and a private HOME outside the temp directory may be permanent.

## Destinations the user configured

The rules cover egress whose destination dev-3.0 chooses. Data sent to a notification hook, webhook or push subscription that the *user* set up is their own data going where they asked. Two conditions keep that from being a loophole:

1. dev-3.0 never ships a default endpoint, so an unconfigured install sends nothing anywhere. Cover it with a test.
2. A relay that carries the payload cannot read it (Web Push is end-to-end encrypted, RFC 8291).

Reference implementation: `src/bun/notification-transports.ts`.
