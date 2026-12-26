# dev3 Agent's account pickers draw the usage list's card, with a plan the provider named

> Extended by `decisions/2026/12/26/account-without-limits-says-so.md`: a sign-in that answers without limits says so instead of "No recent usage data", and a reading shows at any age.

## Context

The header's usage list shows an account as a card: name, team, plan, a bar per limit. The dev3 Agent pickers ran the same facts together as one line of text, with "Subscription" for a plan. The two lists hold different accounts on purpose: the header reads the terminal agents' logins (`agent-accounts/`, `~/.claude`, `~/.codex`) and their status files, the pickers dev3 Agent's own sign-ins (`harness-accounts/`) and the limits their own replies reported.

## Decision

- `AccountIdentityLine` and `AccountQuotaLines` (`rate-limit-ui.tsx`) are the shared parts; `HarnessAccountCard.tsx` feeds them a dev3 sign-in. `HarnessAccountName` stays for an account named inside a sentence.
- **Limits come from the report's `dev3Agent` list**, which now carries every provider's reading, not Claude's alone, each with its `providerId`. One account can hold two subscriptions, so a reader asks by account and provider (`findDev3AgentLimits`).
- **The plan is what the provider said.** ChatGPT's is in its token. Claude's comes with the profile request dev3 already makes: `organization.rate_limit_tier`, else the organization's type, and only for a person's own organization. In a team that tier is the organization's, not the seat's, so a team seat shows "Subscription". It is kept in `dev3-profile.json` under `plans`, which older versions ignore. A plan changes under the same sign-in, so the profile is asked for again after a day.
- Unknown is said: "team unknown", "No recent usage data", and "Subscription" where the plan is not known.

## Risks

- `rate_limit_tier` is undocumented and was not checked against a live answer here. Without it a personal Claude account shows "Max", "Pro" or "Subscription".
- A team seat shows "Subscription" here where its terminal login, which stores the seat's own tier, shows "Max 5x".

## Alternatives considered

- **Usage from Auto's preview**, as before: it knows only the picked model's provider, and the chat and the subagent settings have no preview.
- **Joining the two registries by email**: one person may have both, on different plans, and a matching email proves nothing.
