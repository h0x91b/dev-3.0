# The dev3 chat picks a model first, then an account that serves it

> **Superseded in part on 2026-12-29** by [account-first-then-its-models](../29/account-first-then-its-models.md): the account is picked first. What counts as a route, and that unknown is not unavailable, still holds.

## Context

The chat's settings panel listed only the current account's models, with every account in a separate list below the
effort. To use a model of another account the user had to guess which account had it, switch, and could land on that
account's default model instead.

## Decision

- **Level 1 is the union** of the models of every signed-in account (`model-routes.ts`, `modelEntries`), whichever account
  is current. **Level 2 is the routes** of one model: account + its own provider/id + the sign-in that pays.
- **Two models are one only when the id is the same under `openai` and `openai-codex`**, the pair measured to serve the
  same models. Any other provider pair stays separate rows, told apart by the provider's name or the id.
- **Who pays never changes silently.** Any subscription is one kind, each provider's API key another. A click applies at
  once only when the chat's account serves the model on the same kind (`directRoute`); otherwise the account step opens,
  one route included. Nothing is stored until an account is picked; Back and Escape drop the pick.
- **Unknown is not unavailable.** An account still read, or whose list failed, is named with its state and a Retry and
  offers no route. The worker marks models `unconfirmed` when the provider's own list could not be read and pi's catalog
  stands in, and `unlisted` when the list was read and lacks the model; the host refuses to move a chat to either. On the
  chat's own account unconfirmed models stay usable, because its next message goes there anyway.
- **A catalog is not an answer.** Where dev3 reads no live list (an OpenAI API key, Bedrock), the worker marks models
  `catalogOnly`. Such a route can be picked, and its row says access isn't confirmed before and after the pick. dev3 sends
  no probe: that would be a paid request nobody asked for.
- **A late list only adds rows below.** A newer version of a GPT class can so land under an older one: the older row then
  says "older version" in place of its context size. Rows and routes keep the order they were first shown in while the panel is open,
  and an answer asked for before the accounts changed is read again (`model-lists.ts`). Other accounts are read from the
  panel's first open, two at a time, since each list may start a worker.
- **The host works out the stored mode from the record as it is written** (`saveChoice` takes a function), so permissions
  changed while the models were listed are kept.
- Accounts of one kind and typed name are numbered, and the number stays outside the streamer mask that hides their emails.
  (Superseded wording: until `decisions/2026/12/24/name-accounts-by-their-sign-in.md` this went by the stored label.)
- Arrow keys only move focus in both groups: a pick may change who pays, so it waits for Space or Enter.
- The chip names the model itself, never "Account default"; the full list keeps that row for the chat's own account.

## Risks

- A key without access to a model still lists it, marked as unconfirmed; the first message then fails.
- Retry on an account whose provider list failed can answer the same for up to 5 minutes, the catalog's own back-off.

## Alternatives considered

- **Accounts expanded under every model row**: a long panel with the same labels repeated, unreadable in streamer mode.
- **dev3 picks the best account itself**: one click fewer, but it changes who pays without asking.
