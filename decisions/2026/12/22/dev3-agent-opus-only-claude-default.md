# A direct Claude account defaults to Opus 5.6, else Opus 5.5, never to Fable

## Context

After `dev3-agent-opus-5-6-default` a Claude account that did not offer Opus 5.6, or whose model list could not be read,
still started new dev3 Agent chats on Fable 5.2: the head of the list is the newest family. The user asked that Fable run
only when somebody picks it.

## Decision

- `dev3DefaultModel` (`src/shared/agent-live-models.ts`) is the one place the default is decided. Where the newest model
  is a direct `anthropic` one, the default is Opus 5.6, else Opus 5.5, else null. The account's own startup model still
  wins, and an account whose newest model belongs to another sign-in (ChatGPT, OpenAI, Bedrock) keeps that default.
- **Availability.** Opus 5.5 is in pi's catalog whether or not the account may use it, so `applyAnthropicCatalog` now reads
  `GET /v1/models` for every Claude sign-in and the worker marks what the list lacks (`unlisted`). A list that is denied,
  late, empty or malformed says nothing: Opus 5.5 stays the default and 5.6 is not offered.
- **No default.** The host starts no turn (`HarnessModelChoiceError`), the composer and the Launch dialog ask for a model,
  and a message that waited goes once one is picked. No other model or provider is taken in its place.
- **What the UI names.** The host marks the default (`isDefault`) and every reader uses the mark, not the first row. A
  turn resolves its default through the worker the composer lists with, so a worker of an agent extension set, with a
  list of its own, cannot answer differently.
- A generation the API refuses is not sent again and not moved to another model. Existing chats keep theirs (`heldModel`).

## Risks

- An API gateway behind a custom `baseUrl` that lists Claude under other names now asks for a pick instead of running Fable.
- A chat that began on Fable by default before this change stays on it until the user picks another model.
- Bedrock is untouched: a Bedrock-only account whose newest model is Fable still defaults to it.

## Alternatives considered

- Drop unlisted models from the list: rejected, a user may know better than the list and picks must keep working.
- Fall back to Sonnet, or to another provider, where neither Opus is listed: rejected, that is a silent switch.
- Treat an unreadable list as "no model": rejected, a slow network would block every new chat.
