# The model picker offers to connect a provider, not to sign in again

## Context

The account list is scoped to the selected model. A signed-in account with no sign-in for that model's provider showed a button named Add sign-in, which read as if the existing sign-in were missing or broken. Signing in to the same provider again did not make the account serve the model.

## Decision

`HarnessUnroutedNotes`, shared by chat and launch, keeps a button on both kinds of account, with a different name for each:

- A signed-out account offers **Sign in**.
- A signed-in account with no sign-in for the model's provider offers **Connect a provider…**. Its note names the missing provider and both ways on: connect it, or choose a model the account offers. A known Bedrock equivalent names that model instead.

Both open the same provider chooser. Settings → Accounts uses the same name for it on each account, and the dialog's title repeats it.

## Alternatives considered

- **No button on an incompatible account, only advice to choose another model**: someone with only a ChatGPT sign-in who picks a Claude model could no longer add the Claude sign-in there and had to find it in Settings.
