# Skill suggestions at the caret anywhere in a harness message

## Context

The dev3 composer opened its `/` list only when the message started with the token, because pi expands `/skill:name` only there (`AgentSession._expandSkillCommand`). Users write skill mentions mid-sentence ("проверь /better-u здесь") and got no completion at all.

## Decision

`suggestionToken` (`harness/composer-commands.ts`) reads the `/` token under the caret when it starts the message or follows whitespace, and refuses it when the word around the caret holds another `/` (URLs, `src/x`, `/usr/bin`). `completeSuggestion` replaces only that token, reuses a following space and parks the caret past it, so the list stays closed and typing goes on. Commands are offered only for a token at position 0, since they run only as a whole message. A mid-message pick still inserts `/skill:name`: pi passes it through as text, and the model sees it beside the skill list pi puts in the system prompt.

## Risks

A mid-message `/skill:name` is not expanded, so loading the skill is up to the model reading the mention; only a leading one is guaranteed. A `/word` after whitespace that is not meant as a skill opens the list while it matches a skill name; Escape dismisses it as before.

## Alternatives considered

- Insert `/name` mid-message, as terminal agents read it: two spellings for one skill, and a message later trimmed to start with it would not expand.
- Expand mid-message mentions in the host: changes what a turn sends, out of scope for a composer fix.
- Reuse `findSkillToken` from `useSkillAutocomplete`: it does not accept `skill:` and does not reject a token followed by a path.
