# Start after: inherit the prerequisite's agent, and a person can pre-approve an agent's start

Superseded in part on 2026-12-29 by `decisions/2026/12/29/start-after-stays-on-dev3-agent.md`: a dev3 Agent prerequisite never falls back to the default agent.

## Context

A start-after condition armed without `--agent` started on the global default agent and the registry default account. That is usually not the login the user ran the stacked work on. An agent-armed condition also always opened the launch dialog, so a chain an agent queued overnight waited for the auto-approve timer, and with the timer off it waited for the user.

## Decision

- **Inherit** (`launchVariantFor` in `src/bun/launch-after.ts`): with no `cond.variant`, the variant comes from the prerequisite member that satisfied the condition (`satisfyingMember`: the variant whose PR a GitHub probe saw merge, else the merged member, else the member that reached Completed first by `statusEnteredAt` (it fired the condition; board order breaks ties), else the armed task). It carries the agent and config, plus the login (account and Bedrock profile) only when a person set the condition or pre-approved it (`prerequisiteVariant(prereq, withLogin)`). An agent picks which prerequisite to wait on, so inheriting the login for its dialog, which auto-approves unwatched, would let it pick an account; `resolveLaunchSuggestion` forbids exactly that. A run Auto routed inherits `auto`, using the same main-pane test as resume, so a stale `accountPick` does not override a later pinned account. The waiting task's own stored agent (a reset task) and a coordinator's preset are left alone. The variant is checked with `validateLaunchVariant` (`src/bun/cli-agent-spawn.ts`) when it fires: an account that cannot launch is dropped, then an agent that cannot launch falls back to the default, each with `log.warn`.
- **Pre-approve** (`LaunchAfter.preApproved`): only the card's start-after menu sets it (**Start without asking**, `setTaskLaunchAfterPreApproved`), behind an in-app confirm. It applies only to agent-armed conditions, because person-armed ones already start directly. The RPC carries the `armedAt` the user saw and refuses a condition re-armed since. No CLI flag sets it, and `buildLaunchAfter` never copies it, so a re-arm drops the approval. `claim` compares the flag too, so unticking just before a fire still gets the dialog. When it fires, `requestAgentLaunchApproval` runs with `preApproved: true`. That skips only the dialog: the requester's priority and handoff note still apply, no app window is needed, and a launch dialog already open for the task is joined, not bypassed.

## Risks

- The inherited account may have no quota left at fire time. A pinned account stays pinned, as it was for the prerequisite.
- A fallback (removed agent or account) is only logged; the launch still happens on the default.
- Any client that can call the RPC (a remote browser holding the token) can set the flag. That is the same trust as answering the launch dialog.

## Alternatives considered

- A global setting "never ask for agent start-after launches": rejected. One switch would approve every future agent-armed launch, and the existing auto-approve timer already covers the unattended case.
- A per-project default account: a separate feature, not needed for "the same login as the task before".
- Copying the agent at arm time instead of at fire time: the prerequisite may not have launched yet when the condition is armed, and Auto would be pinned too early.
