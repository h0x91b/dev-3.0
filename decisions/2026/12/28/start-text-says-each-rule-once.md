Partly superseded on 2026-12-29 by `decisions/2026/12/29/shared-agent-prompt-prefix.md`: the README path moved after cwd, the skill catalog omits locations for name-based loading, and the edit tool is optional.

# The start text of a dev3 Agent says each rule once

## Context

The first request of a dev3 Agent chat was about 27,000 Claude tokens before any project file or user rule. An audit of every block found the same thing said two or three times (the engine's tool list beside the real one, tool rules beside tool descriptions, UI and chart sections beside the response style and the pinned catalog) and text for other agents' shells.

## Decision

- **Only second copies went.** Each rule stays in one place: how to use a tool in its description or its one rule line, inline UI in the response style and the pinned `dev3-ui-blocks` catalog, when to load a dev3 skill in the skill list.
- **`base-prompt.ts` replaces the engine's sections instead of patching it.** pi writes `tools` and `docs` unconditionally and ignores an empty replacement, so each keeps one line; `docs` still names the path. pi's `edit` and `write` rules are dropped by comparing them with pi's own tool definitions, so a reworded rule in a later pi shows up again instead of vanishing.
- **dev3's own skills get a short line in the list** (`own-skill-lines.ts`), for dev3 Agent only. Their files keep the long description, because terminal agents choose by it. The user's and the project's skills are listed exactly as they wrote them.
- **The list header is dropped where `skill_load` exists:** it told the agent to `read` the file, against the tool's own rule. Subagents have no `skill_load` and keep it.
- **Bug Hunter isolation is one sentence:** the skill that triggers it carries the full list.
- **The peer-start paragraph is gone:** `buildHandoffMessage` sends the same words as the first message of such a task.
- The identity line stays: nobody has checked whether the subscription sign-in needs it.
- The terminal agents' bodies are unchanged.

## Result

Same capture before and after, tokens by the audit's ratios (about 8% off per block): ordinary task 27.1k to 23.2k, coordinator 33.7k to 29.6k.

## Risks

- The new text costs an open chat one uncached prefix, like any app update that rewords it. It is the same bytes on every turn, so nothing later resets the cache (`in-memory/resent-text.test.ts`).
- A shorter skill line may trigger its skill less often. This was not measured against a provider.

## Alternatives considered

- **A custom system prompt for pi:** drops `tools` and `docs` entirely, but also pi's rules section, which carries every tool's rules.
- **Shortening the skill files' descriptions:** also changes what Claude Code and Codex trigger on.
- **Moving PR, merge and completion rules out:** saves more, and needs a delivery that does not depend on the agent's memory. That is separate work.
