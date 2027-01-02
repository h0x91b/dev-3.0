# A dev3 Agent subagent's executor comes from its role, resolved on the host

> **Superseded in part** by [one-subagent-account-per-provider](../24/one-subagent-account-per-provider.md): the
> agent may name a model and effort for one call when the user asked for it, and a role no longer holds an account or
> Auto. The account follows from the model's provider. "The parent names a role and nothing else" and "Auto" below no
> longer hold; the rest does.

> **Superseded in part** by [subagent-roles-inherit-the-session](../27/subagent-roles-inherit-the-session.md): a role
> nobody chose is no longer asked about. It runs on its chat's account, by default on a lighter model.

> **Added to** by [own-subagent-kinds](../24/own-subagent-kinds.md): `role` may also name one of the user's own
> subagents. It runs as one of these three roles, so what a role may do still holds.

> **Superseded in part** by [subagents-take-auto-by-default](../26/subagents-take-auto-by-default.md): Auto is back as the
> default, for all roles of a provider. An account that refuses before any work hands over to the next subscription.
> A one-attempt replacement is saved for its role when the user ticks "Keep this model".

## Context

A dev3 Agent parent could name a model for a child, but the child always ran on the parent's account. A person with several subscriptions could not put one model in charge and have another account's model do the work, and nothing stopped a parent from spending on a model the user never chose.

## Decision

- **Three fixed roles:** `worker` (the chat's tools and permissions), `scout` and `vision` (read-only tools; only `vision` takes chat images). The parent names a role and nothing else: model, account and effort are the user's.
- **Who does a role:** a one-attempt replacement, else the chat's choice, else the one every chat shares. With none, the user is asked: one sheet per chat, one choice per missing role however many subagents wait on it. Nothing falls back to the parent's account.
- **When it is fixed:** before the subagent takes a slot (`SubagentRouting.prepare`), so a wait for the user holds no slot and a later settings change touches only new work. The account is checked again when the slot is free (`open`). A route that no longer works fails that subagent at once, with the reason; no other account is tried.
- **Payment is part of the choice:** a choice made on a subscription never runs on an API key, even when the same account later signs in with one. The rule is the role's own (`subscriptionOnly` comes from the route, never from the parent): a role on Auto keeps to a subscription under a chat that pays by key, and a role the user put on a key runs under a chat on Auto. The host checks it when the role is resolved and again when its slot is free, and the worker checks every model request. A model may move only to ChatGPT's other key, onto a subscription (`modelOnAccount`). Auto considers subscriptions only and is the task launch's own mechanism (`dev3-auto-account-by-usage`), not a second one.
- **Cancel** ends only that role's waiting subagents, and that role is not asked about again until the user writes or chooses, so an agent cannot loop on the prompt.
- **Restart** does not rerun a failed subagent, which may have changed files. It writes one message to the parent (`subagent-restart` in the ledger, so a second click or another window adds nothing), and the parent reassesses. It may then start one replacement (`restartOf`), in the same role, on the failed one's own route; when that no longer works, the user names who does this one attempt, and nothing is saved.
- **One approval at a time:** children on several accounts can each hold a live confirm. The chat shows the first asked; the clock of a hidden one stands still, or it would run out unseen.
- **Images** are named by content (`img-<hash>`) and read from the chat's active branch only. The parent lists the ones a `vision` job needs; no other attachment and no part of the conversation goes along.
- **What an agent is told** never names an account. The user's view gets a structured `RouteProblem` and names it in their language.

## Storage

Shared choices live in their own file, `~/.dev3.0/harness-subagent-roles.json`: `settings.json` is rewritten whole by older builds, which would drop a key they do not know. A chat's own choices are `harnessSubagentRoles` on its task record or chat entry. A role this build does not know is kept as it is.

## Where the user sees it

Settings → Agents → dev3 Agent holds the shared choices. The composer's model menu has a Subagents row that opens the chat's own in a dialog: three rows with a full picker each do not fit the menu, and drilling in would put a picker's lists inside a popover. The sheet sits in the decision dock with questions and approvals. All of them use the task launch picker without its Mode field.

The strip shows a subagent as "Getting ready" while its route is being settled. Its details name role, model, account, effort and usage.

## Risks

- Every choice is one more thing that can go stale: a removed account or a withdrawn model shows up as a failed subagent, not earlier.
- Whether a provider refused the account comes from dev3's own record of the failure (`provider-auth-recovery`): a rejected sign-in, denied access or a used-up limit. A rate limit or a failed renewal passes, so the same account is tried again. Only an end without that record is judged by its text, where an unusual wording counts as an ordinary failure.

## Alternatives considered

- **Let the parent name an account:** it would have to see the user's accounts, and could spend where the user never agreed to.
- **Fall back to the parent's account when a role has no choice:** silent spending on the most expensive model, which is what the roles exist to prevent.
- **Retry on another account after a refusal:** the child may have changed files, so a blind retry can repeat or undo work. The parent reassesses instead.
