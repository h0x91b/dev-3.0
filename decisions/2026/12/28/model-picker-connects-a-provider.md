# The model picker offers to connect a provider, not to sign in again

> **Superseded in part on 2026-12-29** by [account-first-then-its-models](../29/account-first-then-its-models.md): the button now stands under the models of the account it adds to; the notes about accounts that lack a model are gone.

## Context

The account list is scoped to the selected model. A signed-in account with no sign-in for that model's provider showed a button named Add sign-in, which read as if the existing sign-in were missing or broken. Signing in to the same provider again did not make the account serve the model.

## Decision

`HarnessUnroutedNotes`, shared by chat and launch, names the action by what the account lacks:

- A signed-out account offers **Sign in**.
- A signed-in account with no sign-in for the model's provider offers **Connect a provider…**. Its note starts with the model the account can't run, then names both ways on: choose another model, or connect the provider. Leading with the missing sign-in read as a fault of the account.
- An account with a Bedrock sign-in has no button: its note names the Bedrock equivalent, or says the model isn't in its list.
- An account already signed in to the model's provider, but without the model in its list, has no button either: its note says the model isn't there.

Both buttons open the same provider chooser. Settings → Accounts uses the same name for it on each account, and the dialog's title repeats it.

## Alternatives considered

- **No button on an incompatible account, only advice to choose another model**: someone with only a ChatGPT sign-in who picks a Claude model could no longer add the Claude sign-in there and had to find it in Settings.
