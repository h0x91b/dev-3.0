# A dev3 Agent subagent's executor comes from its role, resolved on the host

## Context

A dev3 Agent parent could name a model for a child, but the child always ran on the parent's account. A person with several subscriptions could not put one model in charge and have another account's model do the work, and nothing stopped a parent from spending on a model the user never chose.

## Decision

- **Three fixed roles:** `worker` (the chat's tools and permissions), `scout` and `vision` (read-only tools; only `vision` takes chat images). The parent names a role and nothing else: model, account and effort are the user's.
- **Who does a role:** a one-attempt replacement, else the chat's choice, else the one every chat shares. With none, the user is asked: one sheet per chat, one choice per missing role however many subagents wait on it. Nothing falls back to the parent's account.
- **When it is fixed:** before the subagent takes a slot (`SubagentRouting.prepare`), so a wait for the user holds no slot and a later settings change touches only new work. The account is checked again when the slot is free (`open`). A route that no longer works fails that subagent at once, with the reason; no other account is tried.
- **Payment is part of the choice:** a choice made on a subscription never runs on an API key, even when the same account later signs in with one. Auto considers subscriptions only and is the task launch's own mechanism (`dev3-auto-account-by-usage`), not a second one.
- **Cancel** ends only that role's waiting subagents, and that role is not asked about again until the user writes or chooses, so an agent cannot loop on the prompt.
- **Images** are named by content (`img-<hash>`) and read from the chat's active branch only. The parent lists the ones a `vision` job needs; no other attachment and no part of the conversation goes along.
- **What an agent is told** never names an account. The user's view gets a structured `RouteProblem` and names it in their language.

## Storage

Shared choices live in their own file, `~/.dev3.0/harness-subagent-roles.json`: `settings.json` is rewritten whole by older builds, which would drop a key they do not know. A chat's own choices are `harnessSubagentRoles` on its task record or chat entry. A role this build does not know is kept as it is.

## Where the user sees it

Settings → Agents → dev3 Agent holds the shared choices. The composer's model menu has a Subagents row that opens the chat's own in a dialog: three rows with a full picker each do not fit the menu, and drilling in would put a picker's lists inside a popover. The sheet sits in the decision dock with questions and approvals. All of them use the task launch picker without its Mode field.

## Risks

- Every choice is one more thing that can go stale: a removed account or a withdrawn model shows up as a failed subagent, not earlier.
- A refusal of the account is recognised from the provider's error text, so an unusual wording is treated as an ordinary failure.

## Alternatives considered

- **Let the parent name an account:** it would have to see the user's accounts, and could spend where the user never agreed to.
- **Fall back to the parent's account when a role has no choice:** silent spending on the most expensive model, which is what the roles exist to prevent.
- **Retry on another account after a refusal:** the child may have changed files, so a blind retry can repeat or undo work. The parent reassesses instead.
