# dev3 Agent is on in every build unless the user turned it off

Supersedes the channel rule of `decisions/2026/12/22/canary-dev3-agent-default.md`. Its storage rules stay.

Superseded in part on 2026-12-27 by `decisions/2026/12/27/stock-default-agent-gives-way.md`: on a new installation where nobody chose a default agent, a signed-in dev3 Agent becomes it when Claude cannot run.

## Context
Since 2026-12-22 dev3 Agent was on in Canary and off in stable. On 2026-12-27 the user decided that the next stable release has it on for everyone. A person must not have to find a switch first.

## Investigation
No release ever wrote the default: `settings.json` holds `experimentalOwnHarness` only after a click on the switch. A stored `false` is therefore always the user's own "off", never an old default. Checked with a profile written by 1.69.1 code: the key is absent until the first click.

## Decision
- `ownHarnessOn(settings)` is `experimentalOwnHarness !== false`, with no channel. The default is still never written.
- The switch, `false` in `settings.json` and `~/.dev3.0/own-harness-opt-out.json` stay: they are how a person keeps it off.
- Ordinary tasks and saved presets do not change: dev3 Agent runs one only when it is picked or saved as the default agent.
- **Coordinators follow the rule of 2026-12-24 in stable too** (the user chose this on 2026-12-27). With no saved pick, or a stock Claude preset saved before dev3 Agent could be picked, a coordinator starts on dev3 Agent once an account with a usable model is signed in. Without such an account it starts on Claude as before.
- The first-run sandbox counts a signed-in dev3 Agent as a usable agent, so a machine without any agent CLI is not stuck.

## Risks
- An "off" made in 1.68.0 or older and then dropped by that build's next save is lost: that person sees dev3 Agent once more. Turning it off again sticks.
- Someone who signs in only to try dev3 Agent on one task gets his next coordinators on it. The changelog says so and names the setting.
- A build up to 1.69.1 opened on the same data still reads "no choice" as off and hides dev3 Agent tasks. They stay on disk.

## Alternatives considered
- **Coordinators on dev3 Agent only when picked**: changes what Canary users have, and the user declined it.
- **Write `true` at the first start**: makes a default look like a choice, and nothing could tell them apart later.
- **Remove the switch**: people who turned it off would get it back.
