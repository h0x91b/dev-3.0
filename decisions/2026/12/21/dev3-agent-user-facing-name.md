# dev3 Agent: the built-in harness gets its own name, and its settings their own section

Superseded on 2026-12-29 by `decisions/2026/12/29/built-in-agent-is-called-bobr.md`: the name is Bobr now. What stays internal, and the agent's own settings page, still hold.

## Context

The agent choices listed the built-in harness as plain "dev3" beside Claude and Codex, the beta switch was "Own harness", and Response style sat between the Default agent and Coordinator agent pickers in Settings → Agents. Users could not tell the app (dev3) from the agent built into it, and a dev3-only control read as a setting of whatever terminal agent was the default.

## Decision

- The built-in harness is called **dev3 Agent** in every user-facing string: the agent choice (`DEV3_AGENT.name`, never persisted, so renaming it touches no data), chat tabs, accounts, the launch dialog, the beta switch "dev3 Agent (beta)", keyboard-shortcut descriptions, extension consent lines and host error messages. It is a proper name and stays Latin in every locale. Copy meaning the app (CLI, data folder, extensions running in dev3, system lines in a conversation) stays **dev3**.
- Nothing internal is renamed: `builtin-dev3`, `harness*` ids and keys, `experimentalOwnHarness`, the agent protocol text and stored data.
- dev3 Agent's own settings live in a **dev3 Agent** section of the Agents category (`dev3-agent` in `BUILTIN_SETTINGS_SECTIONS`, `Dev3AgentSettingsSection.tsx`), after the default/coordinator/library block. Response style moved there; its registry entry and anchor are unchanged, so search and deep links still land on it. Hidden, with the value kept, while the beta is off.

## Risks

A long tab label ("dev3 Agent 2") takes more width than "dev3 2". A later rename of the product would have to touch these strings again, the same as any product name.

## Alternatives considered

- "dev3 harness" — "harness" is jargon most users do not know. "Built-in agent" — generic, and collides with the preset agents dev3 ships.
- dev3 Agent as an entry in the Agents library's agent dropdown — buries one field a dropdown deep, beside preset machinery it has nothing to do with.
- Response style under Accounts → dev3 Agent (wrong owner: sign-ins, not behaviour) or in the conversation's settings chip (per-chat surface; would duplicate a global value).
