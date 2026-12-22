# A dev3 favorite switches to an account that serves its provider

## Context

`decisions/2026/12/21/favorites-carry-dev3-effort.md` kept the selection and showed a toast when the chosen dev3 account did not list a favorite's model. A user with a Bedrock default and Claude subscription accounts then could never apply an `anthropic/...` favorite without first switching the account by hand, though the app knows which accounts sign in to `anthropic`.

## Decision

`AgentConfigPicker`'s favorite `onApply` asks `harnessAccountForProvider` (`src/shared/harness-accounts.ts`) for another account signed in to the model's provider: the registry default when it serves it, else the first in the registry. It switches the launch to that account and parks the favorite (`pendingFav`) until that account's model list loads, then applies it with its effort and names the account in a toast (`privateText`, blurred in streamer mode). While parked, the `livePickGone` fallback and the Effort clamp hold still, since they would otherwise act on the old pick against the new list. `useLiveModels` keys its answer by account as well as agent, so a switch never sees the previous account's list for a render. A list that arrives after the click without the model takes the same switch (`switchAccountFor`), but only while the pick still has something to put back: a favorite a list already confirmed is not chased to another account on a later reload. If the new account lacks the model too, what the favorite replaced comes back (`restoreReplaced`, shared with the late-list path) and the old toast shows. Providers match by exact id: a Bedrock sign-in never stands in for `anthropic`, and the favorite still stores no account.

## Risks

A list that never resolves (worker down) leaves the favorite parked on the new account with the old selection; changing account or harness drops it. The account choice ignores usage limits; Auto-style balancing is not applied here.

## Alternatives considered

- Ask which account to use: rejected, one more dialog for a choice the default/first rule gets right for the common one-subscription case.
- Store the account in the favorite: rejected for the reason the earlier record gives (accounts change more often than model and effort).
- Match `amazon-bedrock/global.anthropic.X` to `anthropic/X`: rejected, a different provider bills and limits differently; the favorite never applies another model.
