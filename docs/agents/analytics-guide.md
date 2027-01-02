# Analytics Guide

How dev3 measures acquisition and retention: the daily report, its definitions, and the numbers that lie. Read before running or changing `scripts/product-analytics/`, or before quoting any GA4 number about dev3. What the app may send is in `telemetry.md`.

**This repository is public.** Never commit real figures, GA property or stream numbers, accounts, keys, reports, notes, raw answers or paths of a person's machine. They live in the private folder only.

## The code is public, the access is not

`scripts/product-analytics/` reaches nothing by itself: without the private folder every command stops with `NO_LOCAL_SETUP`. The maintainer names that folder in the task. It holds:

- `local.mjs` (template: `local.example.mjs`): the property, the streams and a token with the `analytics.readonly` scope;
- `analytics.sh`: a hand-installed copy of the launcher;
- `calendar.json`: holidays, wars and outages, `[{"from","to" or null,"text"}]`. The report names those that touch a compared window. Add one when the maintainer mentions it, close an open one when it ends;
- history, reports, notes and undelivered messages.

The launcher downloads `origin/main` from GitHub into a temporary folder, runs the self-test without access, and only then starts it with the private folder. The maintainer allowed the newest `main` without a further review. **Nothing else may get the access:** no worktree, branch or PR, so never set `DEV3_ANALYTICS_HOME` yourself and never run the code of a checkout against the private folder. Never wire any of this into the build or CI. Changes to `analytics.sh` and `local.mjs` in the private folder are made by hand, on the maintainer's word.

## The daily run

```bash
<private folder>/analytics.sh
```

About a minute and 1k tokens of output: the revision used, undelivered messages, the summary, `checks` and the latest notes. Exit 0 = ready, 2 = no report (the reason is printed; `file` explains it).

1. Look at `summary` and `checks` only. Something odd? This guide first, then one `probe` question. Do not read the whole report or the code.
2. Write `notes/<date>.json`: `{"facts":[],"hypotheses":[],"recommendations":[]}`, at most 3 recommendations, in the report's language. Start from the latest notes, drop what is settled. Then `analytics.sh render --date <date>`.
3. Send `<dir>/message.txt` to the task that asked. Anything left in `queue/` goes first. Sending failed: put the message into `queue/`.

```bash
<private folder>/analytics.sh probe --from 2027-01-10 --to 2027-01-16 --dims date,customUser:app_version --events app_exception --os Windows
```

`--refresh` reads all history again. A failed run changes no report and no earlier snapshot. `LOGIN_REQUIRED`: tell the maintainer a new Google login is needed, never open one.

## Definitions

Changing one breaks comparison with every earlier report: propose it, do not just do it.

- **Release segment (`REL`):** the app's own window of a published build from v1.49.0 on, with a known country. The window is told by its engine: WKWebView, WebView2, WebKitGTK.
- **Newcomer of day D:** first seen with `install_age_bucket = day-0` on D and not in the 30 days before.
- **Work:** `task_created` or `agent_launched`. Opening the app and `heartbeat` are not work.
- **D1:** newcomers of D who worked on the next calendar day. D7, D14, D30: on exactly that day, mature cohorts only.
- **Linking events of one person** without ever asking for an identifier, by unions of unique users: |A ∩ B| = |A| + |B| − |A ∪ B|. Newcomers of D who did not work on D+1 = |P ∪ A ∪ W| − |P ∪ W|, with A = day 0 on D, P = day 0 in the 30 days before, W = work on D+1.
- **Missing is not zero.** A window without data, an unregistered parameter and an immature cohort are shown as missing.

## Numbers that lie

| Looks like | Really | How to tell |
|---|---|---|
| Huge growth of app opens | Test, CI, canary and source builds | Use `REL`; compare `build_channel` and `install_type` |
| Windows users multiply | One machine opened through `dev3 remote`, each fresh tab a new person | `browser`: Edge is the app window, Chrome a tab |
| A country appears with a dozen people | One burst of old versions for a day or two, never seen again | `date,country,app_version`; `checks` reports bursts |
| No users in an early month | A query that touches a dimension drops every row from before it was registered | The same query without that dimension |
| A newcomer every day on one machine | `day-0` is read once at start, an open window keeps it | Cohorts exclude day 0 of the last 30 days |
| `first_visit` is the first launch | GA drops this reserved name for the app; all of it is the website | `install_age_bucket` |
| `first_start` is the first launch | Steps of the first screen, v1.70.0+ | `customEvent:step` |
| Bobr is hardly used | Releases up to v1.70.0 count only launch dialogs, not Bobr chats | `app_version` |
| Nearly every Windows install has an error | True in the data, cause unknown, maybe invisible to people | `error_source`, `error_file` |
| More installs than download clicks | GitHub releases and brew. Site and app are not linked | Never a conversion |
| People leave or come all at once | A holiday, a war, an outage where most users live | `calendar.json`; whether other countries moved too |
| The last day or Friday and Saturday collapse | GA completes a day for up to 72 hours; weekend in Israel | The same weekday |

## GA Data API traps

- At most 9 dimensions per request, **those in the filter included**. `REL` takes 6. Over it: `INVALID_ARGUMENT`.
- Sequential funnels exist only in `v1alpha`. Unions in `v1beta` do the job.
- Never add users across days, events or streams. Cohorts of different days may be added.
- A boolean parameter comes back as `1`, not `true`.
- Parameters of the current day are an empty string until processed. Judge finished days only.
- Rows with equal counts come in random order. Sort before comparing two runs.
- Statistical tests fit people and shares, not event counts: one busy person moves those by hundreds.
- Names of agents up to v1.69.1 were typed by people. Unknown names, sources and file names fold into fixed buckets before they are stored.

## What each version can tell

| Measure | Since |
|---|---|
| `build_channel`, `install_type`, `install_age_bucket`, `terminal_backend`, `cpu_arch` | v1.49.0 |
| `first_start` steps | v1.70.0 |
| Launches and tasks counted on the host, `work_day`, `first_*`, `task_completed`, `dev3_first_run`, a separate app stream, `/thanks/` opened by the app | merged 2026-12-31, the first release after v1.70.0 |
| `agent_name`, `to_status`, `section` in GA | registered 2026-12-31; earlier rows stay `(not set)` forever |
| `launch_source`, `created_by`, `person_work`, `user_state`, `days_in_week`, `since_first_run` in GA | registered 2027-01-02 |

The website is deployed from `main`, not with releases. Check again with `git tag --contains <commit>` and GA metadata: `main` is not a release.

**GA slots:** 50 event-scoped and 25 user-scoped dimensions. Take one only when the code sends the parameter, a question needs it and no built-in field or event answers it. History before registration never appears, so register before the release. Rejected, do not propose again without a new question: `install_os` (equals the visitor's OS on `/thanks/`), `visit_type` (equals `dev3_first_run`), `completed_by` (no decision depends on it), `source` (clashes with the traffic source), `build_commit` and `error_message` (too many values).

## When the release after v1.70.0 ships

`checks` says so once. In this order:

1. One install must not count twice across the old and new stream. Desktop keeps its client id.
2. The app window's `browser` value must be unchanged, or `REL` goes empty.
3. Compare day 0 with `dev3_first_run` for a week before switching the cohort entry.
4. Work will include agents, CLI and automations. Narrow it to `created_by` / `launch_source` = `person` or `first_start`. Until then the base jumps for a technical reason: say so in the report.
5. `/thanks/` opens in the visitor's own browser, so home ∩ `install_thanks_view` links a visit to an install. A lower bound: another browser or a blocker hides it.

## Changing the tool

Small changes that save work every day are welcome, through a normal PR. They reach the keys with the next daily run, so review them as such: nothing new may read keys, start a process or talk to another host. Run `node --no-warnings scripts/product-analytics/selftest.mjs`: synthetic people, no network, no keys. It covers the linking math, history kept after a failure, the lock and HTML escaping. Needs Node 22.13+, no packages. Report text is Russian and lives in `locale/`; everything else is English. A number fooled you? Add a line to the tables above, without the number.
