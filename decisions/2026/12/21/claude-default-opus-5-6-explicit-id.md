# Claude defaults to the explicit `claude-opus-5-6[1m]` id, with no CLI-version gate

## Context

Opus 5.6 and Sonnet 5.6 shipped on 2026-12-21 (`claude-opus-5-6`, `claude-sonnet-5-6`; 1M context, adaptive thinking,
default effort `medium`). Claude Code's docs say "Use Claude Code v2.1.354 or later", and 2.1.354 is the first local
release whose binary carries either id. Older Claude Code greys the model out in its own `/model` picker, yet the user
confirmed `/model claude-opus-5-6[1m]` runs there: Claude Code passes an explicit id straight to the API.

## Decision

- `DEFAULT_CLAUDE_CONFIG_ID` (`src/shared/types/coding-agents.ts`) is `claude-auto-opus56-medium`, launched as
  `--model 'claude-opus-5-6[1m]'`, never the `opus`/`default` aliases.
- Existing installs move once, through the layout resync (`AGENTS_LAYOUT_REVISION` 18): `RETIRED_AGENT_DEFAULT_CONFIG`
  in `src/bun/agents.ts` moves an agent still on `claude-auto-opus55-medium`, and `migrateRetiredSettingsDefault` does
  the same for `settings.defaultConfigId`. An agent with `llmProvider` set (Bedrock) is skipped.
- No Claude Code version floor: unlike Codex's observed 400 (`agent-model-cli-requirements.ts`), the API accepts the
  explicit id from an older CLI, so a floor would only pause launches that work.
- Bedrock: `global.`/`us.` profiles exist (Claude Code Bedrock docs); EU and Japan have none (2.1.354 changelog), so they
  join `BEDROCK_GEO_GAPS`. `SLOT_PIN_HOLDBACK` in `src/shared/llm-provider.ts` keeps 5.6 out of the alias slots a launch
  did not pick, because Opus 5.6 needs Bedrock data retention and a pin defeats Claude Code's own fallback to 5.5.

## Risks

- The one-time move cannot tell "kept the old default" from "picked Auto (Opus 5.5, Medium)"; such a user moves once and
  can pick 5.5 again, which is never undone.
- Account availability is not probed: Enterprise orgs start with 5.6 off, and a claude.ai gateway refuses it until an
  admin lists it. Such a launch fails in Claude Code, not in dev3.

## Alternatives considered

- Gate 5.6 behind Claude Code 2.1.354 in the picker and launch (the unreviewed draft of the cancelled task): rejected,
  it blocks launches the user showed to work.
- New installs only: rejected, the user asked for their own launches to move.
- Pin 5.6 into Bedrock alias slots like every newest model: deferred until retention-free access is verifiable.
