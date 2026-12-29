# dev3 Agent launches pick a model first, and Auto picks a subscription by its own measured usage

> **Superseded in part on 2026-12-29** by [account-first-then-its-models](../29/account-first-then-its-models.md): the picker is account first. Auto itself is unchanged.

> **Superseded in part on 2026-12-28** by [one-usage-figure-per-subscription](../28/one-usage-figure-per-subscription.md): a terminal agent's usage does count for
> Auto where the subscription's own ids match. A matching label still proves nothing.

> **Superseded in part** by [subagents-take-auto-by-default](../26/subagents-take-auto-by-default.md): a reading no longer
> becomes unknown after 5 hours. Each window counts until its own reset. Only an account never measured is unknown.

## Context

A dev3 Agent launch chose an account in a small footer and a model from that account only. One account can hold several
sign-ins (Claude, ChatGPT, API keys), so the footer listed credentials the picked model does not use, and nothing said
which one pays. There was no Auto: usage was measured only for terminal agents' logins, which are other accounts.

## Decision

- **Usage comes from the account's own replies.** The turn worker reads the limit headers (Claude) or the
  `codex.rate_limits` event (Codex) of each reply and sends numbers only. `usage-readings.ts` keeps them per account and
  provider in `dev3-limits.json` in that account's folder. Only a subscription sign-in is recorded. No probe is sent, no
  header or event is stored, and a terminal agent's usage is never used. The limit-tracking switch stops the recording.
- **A reading is fresh for 5 hours**, the short window of both providers, while at least one of its windows is still
  open. A spent window counts at any age until its reset. A reply that leaves a window out keeps the old one with its own
  age. A sign-in change deletes the readings, and a turn still on the old credential cannot write new ones.
- **Only a newer request ends a refusal.** Chats and subagents share an account, so a reply asked for before a refusal can
  end after it. The worker stamps when each request went out (pi's `onPayload`) and when a refusal came. An answer ends the
  refusal only if its request went out later; an older one, or one without a time, changes nothing, its windows included.
  Of several refusals the latest reset stands, so one that names no reset never shortens a known one to 15 minutes. A
  subagent that began before the account's sign-ins changed cannot refuse the new ones.
- **Auto** (`harness/auto-account.ts`) looks at subscriptions that list the exact provider, model and effort. One
  candidate runs unless it is known to be spent. With several, only fresh ones with room compete, through the terminal
  agents' `routeAccount`: lowest use, reservations for launches started together, stable ties. No measured candidate with
  room means a refusal that asks for a manual pick. Unknown is never read as free, and Auto never takes an API key,
  another model or another provider.
- **The choice is made once, before the board moves** (`dev3-launch-accounts.ts`). All variants get an account or none
  starts. The task stores the real account and Auto's reason, so a resume stays on it. An agent's request stays open
  when its account cannot run.
- **The picker is model first** on every launch surface, with an Account field for the ways to run that model, each with
  its own sign-in, email, payment kind and measured usage. A pick that would change who pays asks instead of switching:
  one other subscription is chosen visibly, several wait for the user, an API key is only ever picked by hand.

- **Nobody pays another way than was picked** (`harness/account-model.ts`, `modelOnAccount`). A stored model whose provider
  the account lacks used to run on any other provider with the same model id, API keys included (`sameModelOn`, written
  for ChatGPT's two keys). Reproduced on the wire for pins, default launches, running chats, restarts, retries and Auto
  after a sign-out. A stored model now moves only between `openai` and `openai-codex`, and only onto a subscription.
  A provider known to be signed out refuses the turn by name, before anything is sent.
- **Auto promises a subscription at every turn.** `accountPick.subscriptionAccountId` records it, `run-start` keeps it for
  a retry or planned resume, and the worker checks it again, for subagents' models too. The same provider signed in with
  an API key is refused. The promise ends when the user picks a model without a subscription, or another account, by hand.
- **A subagent is checked as it starts**, which may be after its parent's turn ended (`async-subagents.md`). Refused, it
  sends nothing; its result waits, and so does the turn it would wake.
- **A running turn is held to it at every request** (`holdToSubscription`). pi reads the sign-in anew for each request, so a
  check at the start alone let a turn go on, on an API key that replaced the subscription meanwhile (seen on the wire).

## Risks

- A pin, or a chat from before this, does not record who paid. An API key at its own provider still runs it.
  Superseded by `decisions/2026/12/24/pinned-chat-asks-before-api-key-pays.md`: both record it now, and the chat asks.
- A launch that names no model takes the account's default model, which can be on an API key.
- A chat that had silently moved to another provider now stops until the user signs in or picks a model.
- Readings are passive. An account nobody used in the last 5 hours is "not measured", so Auto among several accounts can
  ask for a manual pick until each has answered once.
- ChatGPT signed in under `openai` reports no limits dev3 knows of, so Auto takes it only when it is the only candidate.
- The Codex event was checked against recorded shapes, not against a live socket.

## Alternatives considered

- **Round-robin**: ignores that one subscription may be nearly spent.
- **Treat an unmeasured account as 60% used**, as terminal routing does: a guess shown as a measurement.
- **Probe the usage endpoints**: a call nobody asked for, with a credential the turn worker alone should use.
- **Read the terminal agents' monitor**: its logins are other accounts, and a matching label proves nothing.

**Update 2026-12-26:** a favorite now stores the account it was saved with and applies that one; the rule here is for favorites saved without one: `decisions/2026/12/26/one-bedrock-account.md`.
