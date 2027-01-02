Superseded in part on 2026-12-31 by `decisions/2026/12/31/built-in-reviewer-and-role-instructions.md`: Reviewer defaults to `inherit` and can save `lower` globally.

> Partly superseded on 2027-01-02 by `decisions/2027/01/02/bobr-subscriptions-per-provider-and-task.md`: a subagent whose model was named keeps the task's subscription too.

# A subagent follows its chat, on a lighter model, unless its role has a choice

## Context

A saved model does not follow a chat that changes model, Auto may take another subscription than the chat's, and a role nobody had chosen stopped the first subagent with a question. This began as an opt-in per role; the maintainer made following the chat the default in the review of #3210, and then a model one class below the chat's.

## Decision

- **Nothing saved means the chat's account, provider and effort on a lighter model**, shown as "Lighter model than the chat". `lowerClassModel` (`src/shared/lower-class-model.ts`): above Sol (Astra) the newest Sol from 6.2 on, above Sonnet (Opus, Fable) the newest Sonnet from 5.6 on. Any other chat model, or an account without one, keeps the chat's own.
- **Only what the account offers under the same sign-in counts:** not a model its list lacks or could not confirm, no variant such as Healthcare, and on Bedrock only the chat's region, as the name before the maker's must match. An effort the lighter model lacks becomes the nearest (`clampEffort`: up first, as pi does); one named in the call is checked against the model that will run.
- **"Same as the chat" is a choice**, stored as `inherit`, for every chat or one. Nothing is written for the default, except `lower` in a chat that sets it over a choice saved for every chat. "Asks when needed" is gone: no role starts by asking who does it.
- `subagentSessionOf` reads the model, effort and payment off the running turn as it calls; the host adds that turn's account. Neither is a tool argument, and what the chat moved to meanwhile does not count. The account brings its own Bedrock profile and region.
- **Only that account and provider key.** No Auto, no provider pin, no failover, and it runs there even if the account is kept out of Auto or its list no longer offers the chat's own model: the parent runs there already. A lighter model must stay on the list (`lighter` on the route). A model or effort named in the call, an own subagent's model and a route already settled still win. A role changed while a job waits, or just before its question appears, counts, also between the two that follow the chat. The model is looked for as the job starts; a follow-up or Restart keeps the one it had.
- **At a limit it waits**, also when the limit meets its very first request, once. A wait ends with the reason when the account is removed, signed out or no longer has the model (one that had no route yet looks for its model anew, so without the lighter one it takes the chat's); for an account the user keeps to, the card changes to that reason. The card also offers another model and account for this start (`subagents-take-auto-by-default`); a model kept there is saved for the role, which then no longer follows its chat, so a waiting job of that role that was not on the card takes that model too, on the accounts of the settings: it asks before a key pays, unless the user keeps to that key. A wait whose limit can no longer be what holds it, because the key's "Always" was taken back, or, for a role with its own model, the subscription went and only a key is left, becomes that question. A Restart does not wait: it asks who should replace it.
- **A key asks once per job**, and again when the job's model changes meanwhile. "Always" is saved per account as `session:<provider>:<account>` in `harness-subagent-accounts.json` and covers only roles that follow a chat on that key, on either model, and copies of its conversation, never the provider's other subagents. Settings lists it with "Ask again" while the account still pays by key. The saved answer outlives a switch to a subscription, as the provider's own account choice does, and counts again if the key comes back.
- **"Ask again" reaches the line.** A route paid by "always" says so (`always`), and the desk looks once more when its slot comes: taken back meanwhile, it asks again, also one that starts from a copy of the conversation, which keeps that copy. One paid "this time" does not, nor one already at work (also one that waits for an AWS sign-in, once its session holds the request that failed), nor one put in line by a dev3 from before that mark.
- **A follow-up or Restart asks as any paid one does.** When its chat is no longer on that key (account, provider or payment of the turn it runs, or between turns of what the next would run on; a lighter model is no move), the card says so and stands apart from the chat's own, and so does a "no" to it. A yes to a card that is no longer true is not taken or saved: the job looks again, and asks anew.
- **Vision on a model without images, whichever of the two it follows to, asks once** which model to use: those that read images and that an account subagents may use can run now, subscriptions first, keys marked. With an effort named in the call, only models that have it. The answer is saved for Vision, for every chat or this one, and also over the chat's own word, or it would ask again. With no such model it ends and says so.
- **One card asks one thing.** Jobs share a card only when their account question and its options are the same. A shared one could offer one job a key that only another job's model needs, or stay on a limit that is over. A "no" ends the jobs on its card, and counts for new jobs on that provider until the user writes again or moves a job there, not for one already open on another card or in line on an "always" since taken back.
- What a role may do comes from the role, so Scout and Vision stay read-only.

## Risks

- "Same as the chat" on an expensive model makes the subagents expensive too; so does the default where the account has no lighter one. Settings and the chat's dialog say so in the line under the roles.
- Bedrock and API keys list models without saying whether the account has access (`catalogOnly`), so those count, or the default would never apply there. Without access to the lighter one its first subagent fails with the provider's reason, and the next wait as after any refusal. "Same as the chat" avoids it.
- A new class above Sonnet or Sol keeps its own model until `lowerClassModel` knows it. A chat on a variant (Astra Healthcare) steps down to the plain Sol.
- **An older dev3 on the same folder** asks who does a role with nothing saved, as it always did. It reads `inherit` and `lower` as not chosen, and drops a chat's word when it changes another role of that chat; the user picks it again. It keeps a `session:` entry and never acts on it.
- An older dev3 that takes over a held job with such a route may move it to Auto at a limit.
- A job an older dev3 held over the update, also one that still waited for a role, has no session on record: it ends and says so, and the agent can start it again.

## Alternatives considered

- **The chat's own model as the default:** built first; the maintainer decided on a class lower. It stays as a choice.
- **Keep "Asks when needed" as a choice:** nobody needs a question they can answer in Settings.
- **An account option per provider ("the chat's"):** it would move all roles of a provider, and leave model and effort to a second setting.
- **Copy the model when the choice is saved:** it misses every later change in the chat.
- **Let Vision fall back to a model that reads images without asking:** the user would pay for a model they did not pick.
- **A field in the role's stored choice for the key's "always":** nothing is stored for the default, and the consent is about an account, not a role.
