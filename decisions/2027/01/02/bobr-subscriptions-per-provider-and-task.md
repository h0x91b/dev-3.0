# Bobr picks a subscription per provider, and a task keeps what it started with

> Status: contract accepted by the maintainer on 2027-01-02. It says how Bobr must behave, not that a release already does. The commits that build it link here and add the supersede notes named under "Older records".

## Context

Bobr already balanced between subscriptions with the same algorithm as the terminal agents, but its accounts had several settings that did not agree: Default in Accounts, Auto in Agents, a separate account for subagents, and nothing in the header's usage menu. An isolated stand with synthetic accounts and a stub provider, which recorded the credential of every request, showed the cost:

- with Auto on, Accounts named a Default that no launch used;
- in one chat the same Sonnet was paid by account A as a default subagent and by account B once the agent named "sonnet" in its call;
- a subagent on another provider took that provider's pin, whatever the chat ran on.

## The principle

**The user picks the model. Inside that model's provider, one subscription serves the whole conversation, subagents included. Only a spent limit or the user moves it, and never to paid API usage without an explicit yes.**

Three questions settle a new case:

1. Could somebody be billed, or a plan be spent, in a way the user did not choose? Then ask, and wait.
2. Would two requests of one conversation, its subagents included, go to different subscriptions of one provider, other than across a move of all of them? Then it is a bug.
3. Does a change made outside the task reach into it? Then it is a bug. Limits and permissions are facts, not settings, and are always read fresh.

## Decisions

| # | Decision | Why | Rejected |
|---|---|---|---|
| 1 | Bobr has settings of its own. It neither inherits nor changes what Claude Code or Codex use. | The row named Bobr must steer Bobr. | Inheriting the terminal agents' choice with exceptions. It was picked first and then withdrawn. |
| 2 | The setting is per provider: Auto (balanced) or one subscription, each on its own. Claude on Auto and GPT on B is valid. | Their limits are independent, so "the freest profile" does not exist. | One default for a whole profile, which ties two unrelated limits together. |
| 3 | The user picks the model, Auto only the subscription. Auto never moves between providers. | The model decides the quality of the work, and the provider follows from it. | Auto choosing a model or a provider by room. |
| 4 | With no default model Bobr asks once and remembers. A background start waits for that answer, and one answer starts every chat that waits. An explicit model in a start wins. | Another agent or a guessed model is not what was asked for. | Falling back to a terminal agent, or quietly taking a model of some profile. |
| 5 | Global settings are starting values. A task takes all of them at its first start, also for providers it has not used, and keeps them over a resume and a restart. A change in the task stays in the task. | Work in progress must not change who pays because of a click elsewhere. | Live propagation to running tasks. |
| 6 | A task remembers the mode, not the limits it saw. Auto chooses by fresh limits at the first use of a provider, then stays while that subscription works. | Old figures are wrong by the time they are used, and staying keeps the choice predictable. | Balancing anew for each subagent, or moving because another subscription has more room. |
| 7 | In a task, the chat and every subagent share one subscription and one mode per provider, whether or not a model was named. Model, effort, fork rules and permissions are as before. | Naming a model is no choice of payer. | A separate account setting for subagents. |
| 7a | A second chat of a task starts from what the task uses now, not from fresh global settings. An account picked by hand in one chat serves that chat and its subagents only: the first stays on A while the second works on B. | It is the same work, so it starts alike. But a click in one conversation must not change who pays in another. | One account for every chat of the task, where the second chat's pick would move the first. |
| 8 | If an old subagent pin names another account than the task, ask once, before the first request that would conflict, which of the two serves this provider for the whole task. No conflict, no question; nor when the user has since set that provider in the new settings, which is the newer word. | Either silent answer would change who is used. | Dropping the pin silently, or keeping two accounts. |
| 9 | Auto at a limit: from the next request, the chat and all its subagents on that provider move together to one suitable subscription. Requests in flight and other providers are untouched. With none left, the task shows that it waits and goes on with the first that opens. | The user chose not to care which one; the task stays on one. | A move by each subagent alone. |
| 10 | A hand-picked account at its limit never moves by itself. dev3 offers another and, with no answer, goes on there after the reset. | Picking by hand means exactly this one. | Treating the pick as a preference. |
| 11 | An automatic continuation never repeats an action that was already done, nor a request the user cancelled or stopped. | A limit is no permission to run things twice. | A blind retry of the last turn. |
| 12 | An API key or paid Bedrock only by explicit choice: never by Auto, an empty default, a fallback, an old profile, or for lack of a subscription. Picking the key by hand as a provider's setting is such a choice: it covers every new task on that provider, background starts included, with no further confirmation, until it is changed. An earlier Default or Always is not, and covers what it said then and no more. Ask again stays. A stale yes does not pay. | Everything else can be undone. Money spent cannot. | A key as the last resort, reading Always or an old Default as consent, or a second dialog after a key was picked by name. |
| 13 | A task that started with a key as its provider's setting pays by that key for all its subagents there, without asking. The task keeps a short print of the key: another key put there past dev3 asks. So does a key picked only inside a chat, an earlier Default or Always, and a task from before this rule. Ask again in the chat's subagent settings takes it back. | The chat and its subagents have one bill, and a background task would otherwise stop at its first helper. | Asking once more per task, or letting any key of the account pay. |
| 14 | When the user replaces an API key with another one of the same provider in the same account, in dev3's own sign-in, the work goes on: chats use the new key from their next message, and subagents the old key already paid for unasked go on with it. The sign-in says so before the key is saved, with no extra confirm or click. Nobody gains a right: a one-time yes stays one-time, an earlier Always covers what it did, and what was taken back stays so. A changed `auth.json` is no choice of the user, so it asks. | The user has just said which key pays. A question after that can come at night, and then the background work stands still until morning. | Asking again per task, which stopped the subagents. Trusting any key found in the file. Asking in the chat as well. |

**A shared sign-in is not a shared policy.** One subscription may be known to Bobr and to a terminal agent. Their choices stay separate, and this record decides nothing about sharing or refreshing tokens.

## Examples to check against

1. **A setting changes under a task.** Monday: a task starts on Claude while GPT is set to B. Tuesday: GPT is set to C for everybody. Wednesday: the task's first GPT subagent uses B. A new task uses C. Had GPT been on Auto, the task would keep Auto and choose by Wednesday's limits.
2. **Two tasks on A, A runs out.** In the one where A was picked by hand, dev3 offers a change and otherwise waits for A. The one on Auto moves with all its subagents on that provider to B at the next request. Its GPT work is not touched.
3. **B has more room, A still works.** The Auto task stays on A, and so does its next subagent.
4. **The same model, named and not named.** Both subagents reach the provider with the credential the chat uses.
5. **Every subscription is out and a key is signed in.** The task waits. The key gets no request.
6. **Two chats in one task.** Both start on A. B is picked in the second: it and its subagents reach the provider with B's credential, the first and its subagents with A's, also after a restart.

Check these by the credential each request carries at a stub provider, not by what the screen says.

## Consequences

- A task may wait although another subscription is free, because that was picked by hand or another provider was needed.
- A changed default does not rescue running tasks. They are changed one by one.
- Parallel subagents load one subscription instead of spreading over several.
- Tasks from before this contract have nothing remembered, so they take the settings in force when they first need them.
- Old stored choices stay on disk and readable. The account registry never holds "auto": an older build would take the first signed-in account, possibly a key.

## Older records

Each carries a note that points here.

| Record | What changes |
|---|---|
| `decisions/2027/01/02/one-bobr-account-default.md` | One default for a whole profile becomes one per provider. |
| `decisions/2026/12/25/auto-is-a-saved-dev3-default.md` | The same. Its rule on the registry stands. |
| `decisions/2026/12/24/one-subagent-account-per-provider.md` | Subagents have no account of their own. |
| `decisions/2026/12/26/subagents-take-auto-by-default.md` | Auto works for the task, not for each subagent. Its payment rules stand. |
| `decisions/2026/12/27/subagent-roles-inherit-the-session.md` | A model named in the call keeps the task's subscription too. |

`decisions/2026/12/23/dev3-auto-account-by-usage.md`, `decisions/2026/12/28/one-auto-selector.md` (how Auto weighs subscriptions) and `decisions/2026/12/24/pinned-chat-asks-before-api-key-pays.md` (consent to a key) stand unchanged.
