# Sign in from the model picker only when signed out

## Context

The account list is scoped to the selected model. A signed-in account missing that model's provider showed the generic Add sign-in action. Signing into an existing provider again did not make it serve the selected model.

## Decision

`HarnessUnroutedNotes`, shared by chat and launch, offers Sign in only for a signed-out account. A row with no sign-in for the model's provider points to choosing a model the account offers; a known Bedrock equivalent still names that model instead. Settings → Accounts keeps the existing provider chooser on each account, named Connect a provider.

## Trade-off

Connecting another provider now starts in Settings rather than in an incompatible account row. Keeping the generic chooser there avoids implying that a valid sign-in is missing or that signing in switches the model.
