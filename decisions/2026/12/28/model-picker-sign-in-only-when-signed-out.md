# Sign in from the model picker only when signed out

## Context

The account list is scoped to the selected model. A signed-in account missing that model's provider showed the generic Add sign-in action. Signing into an existing provider again did not make it serve the selected model.

## Decision

`HarnessUnroutedNotes`, shared by chat and launch, offers Sign in only for a signed-out account. If the account is signed in to another provider, the picker points to choosing a model it offers. Settings → Accounts keeps the existing provider chooser on each account, named Connect a provider.

## Trade-off

Connecting another provider now starts in Settings rather than in an incompatible account row. Keeping the generic chooser there avoids implying that a valid sign-in is missing or that signing in switches the model.
