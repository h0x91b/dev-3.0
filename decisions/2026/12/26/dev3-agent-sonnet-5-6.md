# The dev3 Agent offers Sonnet 5.6, and no account's default moves

## Context

Claude Code presets had Sonnet 5.6 since 2026-12-21. The dev3 Agent did not: its Claude list is pi 1.7.0's catalog, which ends at Sonnet 5.5, plus the models in `src/bun/harness/anthropic-catalog.ts`, which named only Opus 5.6.

## Decision

- `ANTHROPIC_FLOOR_MODELS` adds `claude-sonnet-5-6` as a copy of `claude-sonnet-5-5`. Anthropic's model page gives it the same values: 1M context, 128K output, text and image input, always-on adaptive thinking, efforts low to max, $2 / $10 with cache reads at $0.10 and writes at $2.50.
- It follows the Opus 5.6 rule: listed only where the account's own `GET /v1/models` names it. An account without it is refused by name, never moved to another model.
- `dev3DefaultModel` leaves both 5.6 models out of "newest". Sonnet 5.6 (2026-12-21) is newer than GPT-6.3 Astra (2026-12-11), so without this an account with a ChatGPT and a Claude sign-in would have moved from GPT-6.3 Astra to Opus 5.6.

## Risks

- A later Claude model added here with a newer date moves mixed accounts again unless it joins `NOT_NEWEST`. The `account-routing` contract scenario checks the default of a mixed account.
- When the list cannot be read, Sonnet 5.6 is missing until the next read, as Opus 5.6 is.

## Alternatives considered

- Offer it without asking the account: rejected, an organisation can have it off.
- Drop its release date: rejected, the launch picker of terminal agents sorts by it.
