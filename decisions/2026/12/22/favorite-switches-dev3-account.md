# A dev3 favorite switches to an account that serves its provider

> **Superseded 2026-12-23** by `decisions/2026/12/23/dev3-auto-account-by-usage.md`: a favorite keeps its account when that
> serves the model, else moves only to the one other subscription that does; any other choice is asked for.

## Context

`decisions/2026/12/21/favorites-carry-dev3-effort.md` kept the selection and showed a toast when the chosen dev3 account did not list a favorite's model. A user with a Bedrock default and Claude subscription accounts then could never apply an `anthropic/...` favorite without first switching the account by hand, though the app knows which accounts sign in to `anthropic`.

## Decision

`AgentConfigPicker`'s favorite `onApply` asks `harnessAccountForProvider` (`src/shared/harness-accounts.ts`) for another account signed in to the model's provider: the registry default when it serves it (even by API key: the user chose it for new launches), else the first with a subscription (OAuth) sign-in, else the first with an API key, so only a default API-key account comes before a subscription. `switchAccountFor` then reads that account's model list on the side (`getAgentLiveModels`) and leaves the parent's selection untouched meanwhile. Once the list confirms the model, `applySwitched` sets account, model and effort in one pass and names the account in a toast (`privateText`, blurred in streamer mode). A missing model, an `unknown` answer or a failed request shows the old toast with nothing to roll back. The answer must list the model under the provider the account was chosen for, and an account list that is still loading or failed is read again rather than taken as "no account". An answer that arrives while a launch is being sent waits, and applies only if that launch fails. A target removed or signed out during the wait is not applied. Each wait takes a ticket (`switchingFavorite`): a newer favorite click, any pick by hand (provider, model, mode, effort, AWS profile, account) or unmounting makes the pending answer stale, so it is dropped. Both launch dialogs key their variant rows with `useRowKeys`, not by index, so removing a row unmounts its own picker; by index, the row that moved up inherited the wait. A list that arrives after the click without the model first puts back what the favorite replaced (`restoreReplaced`), then tries the same switch, but only while the pick still has something to put back. `useLiveModels` keys its answer by account as well as agent, so a switch never sees the previous account's list for a render. Providers match by exact id: a Bedrock sign-in never stands in for `anthropic`, and the favorite still stores no account.

The first version switched the account at once and parked the favorite until the new list loaded. Review of h0x91b/dev-3.0#2852 showed that a launch during the wait sent the old model on the new account, an `unknown` list left that pair in place, and a manual pick or second click during the wait was lost; the side read removes the mixed state instead of guarding it.

## Risks

A slow list means the favorite seems to do nothing until it answers; the toast follows when it does. The account choice ignores usage limits; Auto-style balancing is not applied here. Only the chosen account is asked: when it lacks the model, a second account on the same provider is not tried.

## Alternatives considered

- Ask which account to use: rejected, one more dialog for a choice the default/first rule gets right for the common one-subscription case.
- Store the account in the favorite: rejected for the reason the earlier record gives (accounts change more often than model and effort).
- Match `amazon-bedrock/global.anthropic.X` to `anthropic/X`: rejected, a different provider bills and limits differently; the favorite never applies another model.
