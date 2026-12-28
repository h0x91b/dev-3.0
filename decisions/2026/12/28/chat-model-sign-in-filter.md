# Browse chat models by sign-in without switching accounts

## Context

After a subscription limit, the next sign-in may be known before the next model. The Account section only offers ways to run the current model.

## Decision

Keep the combined list from `chat-model-first-picker` and let the chat narrow it before choosing a model. `HarnessSettingsChip` filters by account, exact provider and sign-in type before `modelEntries` merges equivalent models, including when rebuilding confirmation choices after a refresh. Browsing never saves a choice.

## Risks

A removed sign-in leaves no models rather than widening the filter. Account default and typed provider/id belong to the current account, so only All accounts offers them.

## Alternatives considered

Switching on the first click could change who pays before a model is picked. Filtering only the displayed rows could leave a shared GPT model pointing to the wrong sign-in.
