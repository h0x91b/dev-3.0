# dev3 Agent leaves out seven skills that only the Claude apps can use

## Context

dev3 Agent reads the skills in the user's Claude folder, including those the Claude app syncs into `skills/synced/<id>/<name>/`. Seven of them only drive tools of the Claude apps. They cost about 5,000 characters of every chat and send the agent to tools it does not have.

## Decision

`CLAUDE_APP_ONLY_SKILLS` in `src/bun/harness/skill-catalog.ts` names them; the user chose a fixed list with no setting. The catalog drops them, so the prompt, the composer, `/skill:`, `skill_load` and subagents all go without. The files are never touched, and terminal agents still read them.

| Skill | Why it cannot work here |
|---|---|
| `computer-use` | Needs the Claude desktop app's screen-control tools |
| `built-in-browser` | Drives the browser pane inside the Claude desktop app |
| `chrome-browser` | Needs the Claude in Chrome extension's tools |
| `docs` | Only points to the claude.ai docs connector |
| `google-workspace` | A guide to Claude's Google connectors |
| `import-memory` | Writes to Claude's own memory store |
| `morning` | Builds on Claude's connectors, connector cards and scheduled tasks |

Only a copy inside `skills/synced` of `~/.claude` or of the task's pinned Claude folder counts, by its path or its real path. A user's or project's own skill of the same name stays. The Context tab does not mention the dropped files (changed on 2026-12-26 at the user's request: the rows took space and nobody could act on them). Lists older versions saved still hold those rows; `parseHarnessContextItems` drops them on read.

## Risks

- A chat that had loaded or pinned one keeps the text it has; the skill reads as no longer in the catalog and is not restored after a compaction.
- A skill the user uploaded to claude.ai under one of these names is synced into the same folder and is dropped too.
- A new Claude-only skill shows up until it is added to the list. Existing chats miss their prompt cache once.

## Alternatives considered

- A setting: rejected by the user, nobody would want these on.
- Dropping the whole synced folder: `pdf`, `docx`, `pptx`, `xlsx`, `deep-research`, `skill-creator` and `base-artifacts` do work here.
- Matching the name anywhere: hides a project's own `docs` skill.
