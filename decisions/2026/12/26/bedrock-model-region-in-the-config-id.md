# A launch's Bedrock model region travels in its config id

## Context

The geography of a Bedrock model id (`global.`, `us.`, `eu.`, `jp.`) was a setting of the whole agent. A launch could not pick another one, and a favorite could not remember it.

## Decision

- A pick that differs from the agent's own is stored as `<presetId>|geo=<geo>`, like a live model's `|model=` (`src/shared/agent-live-models.ts`). Tasks, panes, resume, columns, automations and favorites carry `configId` already, so none of them changes.
- `findAgentConfig` puts it on the config as `bedrockGeo`, and `withBedrockGeo` swaps it into the agent once, before the launch env is built. Every model slot follows it. The agent record is never changed by a launch.
- A pick equal to the agent's own is stored without a suffix: it follows the agent if that changes later.
- In Settings the same field sets the agent's own `geo`.
- A model with an id mapped by hand ignores the region, so the field is hidden for it and a region picked before is dropped.
- Regions without the model, and regions that do not match the profile's AWS region, are said and never blocked: the table in `llm-provider.ts` is a snapshot.

## Risks

An older dev3 does not know the suffix and starts the task on the agent's default preset. Code that looks a preset up by exact id must use `findAgentConfig`.

## Alternatives considered

A separate field beside `bedrockProfile`: some thirty places would have to pass it on, and a missed one would quietly run in, and bill, another region. One preset per region: four times the list.

**Update 2026-12-26:** the regions now include `au` and `ca`, and dev3 Agent picks the region apart from the model too: `decisions/2026/12/26/one-bedrock-account.md`.
