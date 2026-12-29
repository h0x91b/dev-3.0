# A subagent role can run on what its chat runs on

## Context

A saved model does not follow a chat that changes model, and Auto may take another subscription than the chat's. The user asked for one opt-in setting per role: same provider, account, model and effort as the session.

## Decision

- **Stored as the word `inherit`** in place of a role's choice, for every chat or one. `subagentSessionOf` reads the model, effort and payment off the running turn as it calls; the host adds that turn's account. Neither is a tool argument, and what the chat moved to meanwhile does not count. The account brings its own Bedrock profile and region.
- **Only that account and provider key.** No Auto, no provider pin, no failover. It runs even where the account's list no longer offers the model, since the parent runs it. A model with one effort level is passed on without a level. A model or effort named in the call, an own subagent's model and a route already settled still win; an own subagent without a model follows its role. A job that meets the limit after its route was settled follows a role changed since; if the new choice asks a question of its own, that one must be answered or cancelled first.
- **At a limit it waits** and starts by itself, like any other subagent, also when its slot came too late. A Restart does not wait: it asks who should replace it, as for every role.
- **A key asks once per job**, in words of its own: the chat pays by key, whatever subscriptions exist. The answer survives a wait for a limit, but not an app restart before the job has its route: then dev3 asks again. "Always pay" keeps the whole provider to that key, as its button says.
- **Vision on a model without images does not start.** The user reads which models can be set instead: those that read images and that an account subagents may use can run now, one per provider first, subscriptions first, three at most. The agent is told not to choose. The chat's own dialog warns before that.
- What a role may do comes from the role, so Scout and Vision stay read-only.

## Risks

- A Scout on Inherit costs what the chat's model costs. The hint says so.
- **An older dev3 on the same folder** reads `inherit` as not chosen. In a chat that overrides a shared model with Inherit it uses the shared model, and when it changes another role of that chat it writes the chat's choices without the Inherit. The shared file keeps it. Nothing is moved or renamed. The chat's Inherit stays lost after a return to the newer app, so that role then runs on the shared choice, which can be another model or account, or asks; the user picks Inherit again.
- An older dev3 that takes over a held job with an inherited route does not know that word, and at a limit may move the job to Auto.
- A job an older dev3 held over the update has no session on record: it ends and says so, and the agent can start it again.

## Alternatives considered

- **An account option per provider ("the chat's"):** it would move all roles of a provider, and leave model and effort to a second setting.
- **Copy the model when the choice is saved:** it misses every later change in the chat.
- **Let Vision fall back to a model that reads images:** the user would pay for a model they did not pick.
- **A second field beside the roles for older builds:** two places to disagree about one choice, for a loss that one click repairs.
