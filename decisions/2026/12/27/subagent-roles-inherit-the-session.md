# A subagent runs on what its chat runs on, unless its role has a model

## Context

A saved model does not follow a chat that changes model, Auto may take another subscription than the chat's, and a role nobody had chosen stopped the first subagent with a question. This began as an opt-in per role; the maintainer made it the default in the review of #3210.

## Decision

- **Nothing saved means the chat's account, provider, model and effort**, shown as "Same as this chat". Nothing is written for it, so an older dev3 reads the file as before. The word `inherit` is stored only in a chat that sets it over a model saved for every chat. "Asks when needed" is gone: no role starts by asking who does it.
- `subagentSessionOf` reads the model, effort and payment off the running turn as it calls; the host adds that turn's account. Neither is a tool argument, and what the chat moved to meanwhile does not count. The account brings its own Bedrock profile and region.
- **Only that account and provider key.** No Auto, no provider pin, no failover, and it runs there even if the account is kept out of Auto or its list no longer offers the model: the parent runs there already. A model or effort named in the call, an own subagent's model and a route already settled still win. A role changed while a job waits, or just before its question appears, counts.
- **At a limit it waits**, also when the limit meets its very first request, once. A wait ends with the reason when the account is removed, signed out or no longer has the model; for an account the user keeps to, the card changes to that reason. A wait whose limit can no longer be what holds it, because the subscription went and only a key is left, becomes that question. A Restart does not wait: it asks who should replace it.
- **The chat's key pays without a question.** The user chose it for the chat, and a chat asks before a key replaces its subscription (`pinned-chat-asks-before-api-key-pays`). dev3 still asks when a subagent would pay by a key its chat is not on: a role with its own model, or a follow-up or Restart after the chat left that key: account, provider key and payment of the calling turn must all match. Such a one no longer follows the chat, and finds its account as any other paid run does: the account the user keeps to, else a subscription of that provider, else the question. A model its account no longer lists then ends with that reason.
- **Vision on a model without images asks once** which model to use: those that read images and that an account subagents may use can run now, subscriptions first, keys marked. With an effort named in the call, only models that have it. The answer is saved for Vision, for every chat or this one, and also over the chat's own `inherit`, or it would ask again. With no such model it ends and says so.
- **One card asks one thing.** Jobs share a card only when their account question and its options are the same. A shared one could offer one job a key that only another job's model needs, or stay on a limit that is over. A "no" ends the jobs on its card, and counts for new jobs on that provider until the user writes again, not for one already open on another card.
- What a role may do comes from the role, so Scout and Vision stay read-only.

## Risks

- An expensive chat model makes its subagents expensive too. Settings and the chat's dialog say so in the line under the roles, also for an API key. Several can start at once on a key with no stop in between.
- **An older dev3 on the same folder** asks who does a role with nothing saved, as it always did. It reads a chat's `inherit` as not chosen, uses the shared model there, and drops the word when it changes another role of that chat; the user picks it again.
- An older dev3 that takes over a held job with such a route may move it to Auto at a limit.
- A job an older dev3 held over the update, also one that still waited for a role, has no session on record: it ends and says so, and the agent can start it again.

## Alternatives considered

- **Keep "Asks when needed" as a choice:** nobody needs a question they can answer in Settings.
- **An account option per provider ("the chat's"):** it would move all roles of a provider, and leave model and effort to a second setting.
- **Ask before subagents spend on the chat's key**, with a saved "Always" of its own: built first, as the review of #3210 asked. It repeated a choice the user had made, and needed a second consent store, a row in Settings to take it back, and rules for jobs already waiting.
- **Copy the model when the choice is saved:** it misses every later change in the chat.
- **Let Vision fall back to a model that reads images without asking:** the user would pay for a model they did not pick.
