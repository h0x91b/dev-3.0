# A dev3 account is named by the sign-in that serves the model, not by its stored name

> Extended by `decisions/2026/12/24/dev3-account-cards-share-the-usage-list.md`: the plan is kept too, the profile is asked for again after a day, and pickers show an account as a card.
>
> Extended by `decisions/2026/12/28/model-picker-connects-a-provider.md`: an account with no sign-in for the model's provider offers "Connect a provider…", not "Add sign-in".

## Context

An account got its name from its first sign-in and kept it when another one was added. An account made with ChatGPT that also held a Claude subscription was offered as "ChatGPT" for Claude Opus, in every place with its own mix of label, kind and email. Accounts left out of the list were only counted.

## Decision

- `src/shared/harness-account-label.ts` is the one way to name an account: for a model, the sign-in that serves its provider (provider, email, team or "Personal"); without a model, every sign-in. The renderer uses `HarnessAccountName` and masks each private part itself, so "Personal" and the provider stay readable in streamer mode. `label` alone is never shown while there is a sign-in to name.
- **A typed name is kept and shown beside the facts, in quotes.** `accounts.json` gains `named: "auto" | "user"`. Older versions of dev3 ignore it and drop it when they rewrite the file; then, and for every account made before, a name counts as automatic when it is one dev3 could have given (a closed list, checked against pi's providers). Someone who typed exactly "ChatGPT" before this change loses it from view; typing it again keeps it. `label` stays filled for older versions.
- **Whose sign-in it is comes from what is already on disk**: the ChatGPT token's plan claim (an unknown plan counts as a team's, because a team may be billed; it names no workspace, so the label says "Team workspace"), Copilot's enterprise domain, Bedrock's AWS profile. With nothing known the label says so.
- **Claude's organization comes from the profile request dev3 already made for the email**, in `dev3-profile.json` under `teams`. An account whose email was stored before is asked about once more in the background; an answer without an organization is stored as `null`, so it is never asked again. A failure is tried once per token and run.
- Stored records (a chat's runs, a subagent's route, a problem) keep account id and provider, and the view names them by today's sign-ins. The stored label is only for an account that was removed.
- An account that does not serve the model is named with its reason: signed out, no sign-in for that provider, or a list without the model. The first two open the sign-in.

## Risks

- Anthropic's profile endpoint and its `organization_type` values are not documented. An unknown type with a name shows as a team, unless it is the "<email>'s Organization" every person gets.
- An old run on an account that was signed in to someone else since is named by the new owner.

## Alternatives considered

- **Renaming accounts on load**: rewrites names the user may have typed, and an older dev3 would still show the stale ones.
- **Reading the ChatGPT workspace name**: needs a request dev3 Agent does not make today.
