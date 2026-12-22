# The dev3 Agent runs Opus 5.6 by default on a Claude sign-in that offers it

Superseded in part on 2026-12-22 by `decisions/2026/12/22/dev3-agent-opus-only-claude-default.md`: an account without Opus 5.6 defaults to Opus 5.5 instead of Fable 5.2, and to no model where it lists neither.

## Context

Claude Code launches have defaulted to `claude-opus-5-6[1m]` since `claude-default-opus-5-6-explicit-id`. The dev3 Agent
did not: a chat with no model runs the head of `dev3ModelOrder`, and pi 1.7.0's `anthropic` catalog has no Opus 5.6, so a
Claude account led with Fable 5.2 (the newest family it did have).

## Decision

- **Catalog.** `src/bun/harness/anthropic-catalog.ts` adds `claude-opus-5-6` as a copy of `claude-opus-5-5` (same window,
  output limit, price and always-on thinking per Anthropic's model pages). A listing adds it only when the account's own
  API names it in `GET /v1/models`: an organisation can have it off, and the head of the list is what a chat runs. A
  turn registers it without asking, so a picked model still resolves when the list cannot be read.
- **Other sign-ins.** In `dev3ModelOrder` Opus 5.6 takes the head only from another `anthropic` model. An account that
  also holds a ChatGPT, OpenAI or Bedrock sign-in keeps the default it had, with Opus 5.6 next.
- **Existing chats.** A chat with no picked model would move on its next turn, and again whenever the list could not be
  read. A Claude chat on Default now keeps the model of its last run (`heldModel`), shown as its model. A run whose model
  was named records `modelPicked`, so going back to Default from a pick still takes today's default. Picking Default on a
  held chat stores today's default by name.
- A picked model and the account's own startup model win as before. Bedrock ids, routing and order are untouched.

## Risks

- The `/v1/models` request with a Claude subscription token uses the bearer and beta header pi sends with a turn; it was
  tested against a local stand-in, not a real account. If the API refuses it, that account stays on Fable 5.2.
- An organisation under zero data retention may see the model listed and still get a 400, as with Fable 5.2 before.

## Alternatives considered

- Add the model unconditionally, like the Bedrock and ChatGPT floors: rejected, it would make an unavailable model the default.
- Upgrade pi: the bundled release lacks the model, and an upgrade would still not know what an account may use.
- Move existing chats too: rejected, the model of a running conversation is not ours to change.
