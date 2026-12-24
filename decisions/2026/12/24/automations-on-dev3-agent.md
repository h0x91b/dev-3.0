# Automations run on dev3 Agent, and an unattended run stops instead of guessing

## Context

Automations offered terminal agents only, and their "default" meant the terminal default: `dev3-harness-is-a-launch-variant`
(items 9 and 10) kept dev3 out because nobody watches the runs. The user asked for dev3 Agent there, with "default agent"
meaning the real one. A run's history said "ok" once its task existed, whatever the turn did.

## Decision

- **Saved defaults do not move.** `agentId: null` alone still means the terminal default, and the file is not migrated.
  `defaultAgent: "launch"` (every new default) follows the user's real default at each run. The editor names the old kind
  "Terminal default agent" and offers it only to automations that have it.
- **An explicit pick** keeps account, effort and AWS profile in `launch`. It counts only while `launch.agentId` is the
  automation's `agentId`, because an older build changes just that field.
- **The start is settled before a task exists** (`automation-launch.ts`). dev3 off, no account, signed out, removed, no such
  model, a known limit, or an API key nobody allowed: the run is recorded as `blocked` with the reason. It never falls back
  to another account, a key or a terminal agent. Only "Default agent" with dev3 switched off runs the terminal default,
  as Settings says for every start. An account's unreadable model list does not block; an unreadable registry fails the run.
- **An API key needs a consent of its own**, `apiKeyAccountId`, ticked in the editor and tied to that account. The task's
  payment is stamped from it, so a key can never be recorded as "what the user picked" by a run. The CLI cannot give it,
  since its caller may be an agent, and changing the agent or preset without it takes it back.
- **A removed default account blocks too.** `removeHarnessAccount` makes the first remaining account the default;
  `defaultAccountId`, refreshed by every save and run, tells that from the user choosing another default.
- **A scheduled run does not start while an earlier one waits for the user** (question, permission, payment). The waiting
  task is found on the board, not in the 20-entry history. Working, failed and finished runs hold nothing, and Run now
  always starts. The alert goes to the waiting card.
- **One alert per cause.** A repeat raises the count on the same history entry, so it neither alerts nor pushes real runs out.
- **Outcomes come from the conversation's ledger** (`automation-outcomes.ts`): on every turn change, scheduler tick and list.
  `finished` is final: a later chat in that task is the user's own. A run whose task is gone keeps its last outcome.
- dev3 closed, asleep or restarting at the time: unchanged, `missed` after 5 minutes and the catch-up policy.

## Risks

- One forgotten question stops an automation until it is answered, dismissed or its task closed.
- An older dev3 on the same data ignores the new fields: it runs a new default on the terminal default, and an explicit
  dev3 pick on the default dev3 account. It shows a `blocked` run as missed.
- A blocked run is not retried when the limit resets; the next occurrence is the retry.
- A limit is known only from the account's own replies, so a run can still hit one during its turn and end as failed.
- Terminal agents report no outcome: their runs keep saying only that the task was created.

## Alternatives considered

- **Move saved defaults to dev3**: silently changes the agent, its permissions and who pays.
- **Start anyway and let the chat ask**: right for a person; for a schedule it grows a pile of waiting cards.
- **Read "an API key pays now" as consent, as a launch dialog does**: the subscription may have gone since the save.
- **Fall back to the terminal agent, as a coordinator does**: another bill and other permissions, with nobody to notice.
