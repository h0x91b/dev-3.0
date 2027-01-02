**Superseded in part on 2026-12-26 by `decisions/2026/12/26/subagents-take-auto-by-default.md`:** the account is Auto's by default and moves at a limit without a question. "With one account there is nothing to choose or show" holds only for a subscription. "One account per provider", "ask at a limit" and the table of old settings hold only for an account the user keeps to. Models on request and "a key is never taken unasked" stand.

> Partly superseded on 2027-01-02 by `decisions/2027/01/02/bobr-subscriptions-per-provider-and-task.md`: subagents have no account of their own; they use the one their chat uses at that provider. A pin saved before is asked about once.

Partially superseded on 2026-12-25 by `decisions/2026/12/25/subagents-say-when-they-wait-for-an-account.md`: a subagent no longer waits overnight for an answer. It starts by itself once the chosen account works again, and its parent is told that it waits.

# Subagents: a model on request, one account per provider

Superseded in part by [subagent-roles-inherit-the-session](../27/subagent-roles-inherit-the-session.md): a role with nothing saved uses the chat's account instead of the provider choice.

## Context

`route-subagents-by-role` let the agent name a role only, and let every role hold its own account or Auto. Two things
were wrong with it in use. A user who said "do this one on Opus" could not get it without changing a saved setting. And
three roles times several accounts made a grid of choices for what is one question: which subscription pays.

## Decision

- **A call may name `model` and `effort`, for that subagent only.** The tool text allows it only when the user asked, in
  the chat or in a standing instruction, never to save or to spend. It changes no saved choice, and it is kept with the
  subagent, so a retry and a restart of dev3 run the same model. The role still decides the permissions.
- **A name is matched on the host against the live catalogs** (`subagent-model-name.ts`). A bare family name means its
  newest model ("opus"). A name that fits several families ("gpt"), or none, starts nothing and returns the close
  choices, and so does an effort the model lacks or a model without images for Vision. It never becomes another model.
- **One account per provider serves all roles.** With one account there is nothing to choose or show. With several, one
  row per provider stands under the roles.
- **An account that is signed out or at its limit: ask.** The subagent waits and one button switches, for good or for
  this start. Other subagents and the chat go on. The user accepted that a subagent then waits overnight.
- **A key is never taken unasked:** the payment is saved with the account, and a subscription that became a key asks.

Task launch keeps its own account choice and Auto.

## Settings from before

The payer must not change by itself, so an old choice is read, not rewritten:

| Saved before | Now |
|---|---|
| All shared roles of a provider agree on account and payment | That account |
| They differ | Ask once, Worker's preselected |
| Auto with one subscription | That subscription |
| Auto with several | Ask once, the one Auto would take preselected |
| A chat's own choice names another account | Ask once in that chat; its model and effort stay |

Running and held subagents keep the account they started with.

## Storage

The accounts are in a new file, `~/.dev3.0/harness-subagent-accounts.json`. An older dev3 rewrites the roles file as
`{ roles }` and would drop a key beside it. Role choices still carry `accountId` and `payment`, so an older dev3 can
read them, plus `byProvider: true`. An older dev3 drops that mark when it edits a role, which is how such an edit is
noticed and treated as an old choice again.

Sunset: the old form is read for as long as a build from before this change may share the folder, at least two versions.

## Risks

- The agent may name a model nobody asked for. The strip and the details say "asked in chat", so it is visible, but the
  text is the only guard.
- "Newest of the family" moves when a provider ships a model. The strip shows the exact one.

## Alternatives considered

- **Switch by itself to another subscription at a limit:** work goes on at night, but on an account the user did not
  choose. The user chose to be asked.
- **Keep the account per role behind an "advanced" switch:** two ways to answer one question, and both to be tested.
- **Take the closest model for an unclear name:** the user would pay for a model they did not name.
