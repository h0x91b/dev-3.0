# Start after: a dev3 Agent prerequisite never falls back to another agent

## Context

A start-after condition with no agent of its own reuses the awaited task's agent. The check behind it (`validateLaunchVariant`) knows only stored agents, and `builtin-dev3` is never stored, so every dev3 Agent prerequisite counted as unknown and the task silently started on the default agent.

## Decision

- `launchVariantFor` (`src/bun/launch-after.ts`) sends a dev3 prerequisite to `dev3FollowUp` (`src/bun/dev3-launch-suggestion.ts`): the mode the run really had, its model, and the login under the same rule as before.
- **No fallback.** Off, signed out, a model no account offers or a task that already ran in a terminal ends the start, and the reason goes on the card. A terminal agent bills and behaves differently, so swapping it in is the user's choice. **Start now** settles the agent before it claims, so a refusal keeps the condition.
- While dev3 Agent is off its tasks are hidden from `loadTasks`. The prerequisite is read with `loadHiddenHarnessTasks` too, or it would look deleted and start the default agent.
- **Someone else's code starts in Ask**, whatever the awaited run or Settings hold. dev3's usual default there is Bypass
  (`foreign-review-bypass-default`), but this start used to land on a terminal agent with its own, often stricter, preset, and
  nobody picked a mode for it. A person can still pick Bypass in the launch dialog.

## Risks

An unattended chain now stops, visibly, where it used to go on with another agent.

## Alternatives considered

- *Teach `validateLaunchVariant` about dev3.* Its callers catch the error and fall back, and `agent spawn` shares it, where dev3 is never valid.
