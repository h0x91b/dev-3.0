# dev3 artifacts can be turned off per project, in the template setting

## Context

A user works with another artifact tool in some projects and had to argue with agents that kept making dev3 artifacts. `DEV3_ARTIFACT_TEMPLATE=off` only drops the dev3 look: the agent still publishes through dev3. The protocol and the `dev3-artifact` / `dev3-share-artifact` skills both teach artifacts, and the skills are installed once for every project.

## Decision

- **One control.** The template setting is now called "dev3 artifacts" and has a fourth mode, stored as `"disabled"` in the same `artifactTemplate` fields (`"off"` already means free-form HTML on disk). A project can override it; the global default stays on.
- **One source at launch.** `ensureArtifactTemplateEnv` returns only `DEV3_ARTIFACTS=off`. The launch sites derive the protocol variant and the skill hiding from that env.
- **Protocol.** `skillBodyFor(family, mode, true)` and `harnessSkillBodyFor(mode, true)` replace the artifact section with a short "dev3 artifacts are off" rule.
- **Installed files** are shared by every project, so they tell the reader to check `$DEV3_ARTIFACTS`. The two skill descriptions start with the same condition.
- **Hiding the skills**, where the CLI has a way (`src/shared/artifacts-switch.ts`):

| Agent | How |
|---|---|
| Claude Code | `skillOverrides: user-invocable-only` in a separate managed settings file |
| Codex 0.120+ | `-c skills.config=[{name,enabled=false}]`; an older version demands `path` and refuses to start |
| pi, omp | the generated extension removes them from the system prompt |
| dev3 Agent | `disableModelInvocation` in `turnSkills` |
| OpenCode V1 | env `OPENCODE_PERMISSION={"skill*":{name:"deny"}}` |
| Gemini | env `GEMINI_CLI_SYSTEM_DEFAULTS_PATH` naming a dev3 file with `skills.disabled` |
| OpenCode V2, Cursor, Copilot, Antigravity | not hidden: the off rule and the description condition only |

- **An explicit request still works.** `dev3 show-artifact` publishes as before and adds one line saying the project has artifacts off. Published artifacts are not touched.

**Added 2026-12-27, OpenCode V1 and Gemini** (`applyArtifactsOffEnv` in `src/bun/agents.ts`), checked on OpenCode 1.18.15 and Gemini 0.46.0:

- The OpenCode key is `skill*`, not `skill`: OpenCode merges the env over the user's config, so `skill` would replace their `"skill": "deny"` and bring every other skill back.
- Neither variable is set over one the user already has (preset, project or process env), nor over an installed Gemini `system-defaults.json`. The skills then stay visible.
- The others have no per-run switch. Copilot 1.0.83 reads `disabledSkills` only from its user or repository settings, and moving `COPILOT_HOME` moves the login too. Cursor only knows `disable-model-invocation` inside the shared skill file. OpenCode V2 dropped `OPENCODE_PERMISSION`; its `OPENCODE_CONFIG_CONTENT` with `permissions` may work but was not tried. No switch was found in Antigravity's docs, and it was not installed to check.

A terminal agent learns about a change at its next launch or resume; a dev3 Agent chat at its next turn.

## Risks

It is guidance, not a block: an agent can still run `dev3 show-artifact`. A resumed Cursor or OpenCode session keeps the old protocol in its history; `dev3 current` names the setting for it. An older app version sharing `settings.json` does not know `"disabled"` and treats it as the default.

## Alternatives considered

- **A separate switch beside the template setting**: two controls for one subject, and a template choice that does nothing while the switch is off.
- **Uninstalling the skills**: they are shared, so one project would remove them from all.
- **Refusing `show-artifact` when off**: breaks the explicit request.
