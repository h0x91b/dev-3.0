# Start after: inherit the prerequisite's agent, and a person can pre-approve an agent's start

## Context

A start-after condition armed without `--agent` started on the global default agent and the registry default account. That is usually not the login the user ran the stacked work on. An agent-armed condition also always opened the launch dialog, so a chain an agent queued overnight waited for the auto-approve timer, and with the timer off it waited for the user.

## Decision

- **Inherit** (`launchVariantFor` in `src/bun/launch-after.ts`): with no `cond.variant`, the variant comes from the prerequisite member that satisfied the condition (`satisfyingMember`: the merged one for `merged`, the completed one for `completed`, else the armed task). It carries the agent, config, account and Bedrock profile (`prerequisiteVariant`). A run Auto routed (`accountPick` set) inherits `auto`, not the account Auto picked. The variant is checked with `validateLaunchVariant` (`src/bun/cli-agent-spawn.ts`) when the condition fires. If the account cannot launch, the launch drops it; if the agent cannot launch either, it uses the default. Each fallback logs `log.warn`. A person-armed condition launches the inherited variant directly. An agent-armed one preselects it in the dialog, which is also what an unwatched auto-approval launches. "Start now" uses the same variant.
- **Pre-approve** (`LaunchAfter.preApproved`): only the card's start-after menu sets it (**Start without asking**, `setTaskLaunchAfterPreApproved`), behind an in-app confirm. It applies only to agent-armed conditions, because person-armed ones already start directly. No CLI flag sets it, and `buildLaunchAfter` never copies it, so an agent that re-arms the condition drops the approval. When it fires, `requestAgentLaunchApproval` runs with `preApproved: true`. That skips only the dialog: the requester's priority and the handoff note still apply, and no app window is needed.

## Risks

- The inherited account may no longer have quota at fire time. Inheriting `auto` covers routed runs. A pinned account stays pinned, as it was for the prerequisite.
- Any client that can call the RPC (a remote browser holding the token) can set the flag. That is the same trust as answering the launch dialog itself.

## Alternatives considered

- A global setting "never ask for agent start-after launches": rejected. One switch would approve every future agent-armed launch, and the existing auto-approve timer already covers the unattended case.
- A per-project default account: a separate feature, not needed for "the same login as the task before".
- Copying the agent at arm time instead of at fire time: the prerequisite may not have launched yet when the condition is armed, and Auto would be pinned too early.
