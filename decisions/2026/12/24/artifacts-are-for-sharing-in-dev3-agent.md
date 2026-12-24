# In a dev3 Agent chat the reply is the report; an artifact is for sharing

## Context

dev3 Agent draws blocks, charts, diagrams, pictures and media inside its reply. The protocol still said that any report a human reads defaults to a dev3 HTML artifact, so users got the same content twice. The user ruled on 24 December 2026 that the reply is the default and a full artifact is for something to share, or for an explicit ask. He also ruled that a shared artifact must be readable by anyone, whatever the profile of the person who asked.

## Decision

- `ARTIFACT_CHAT_RULES` (`src/shared/agent-skill-content.ts`) goes to dev3 Agent. Three reasons for an artifact stay: it is for other people, the user asked for one, or it must work as a page (filters, a form, live data).
- "Too long", "many charts" and "meant to be kept" are no longer reasons. A reply can hold several blocks and charts, and the chat is kept.
- `ARTIFACT_FORMAT_RULES` stays for agents in a terminal: they have no inline blocks, so an artifact is still how they show a report.
- `ARTIFACT_READERS_RULE` goes to both, to the `dev3-artifact` and `dev3-share-artifact` skills, and in longer form to `AUTHORING.md`. The user profile block says that artifacts and texts for other people ignore it.
- The `dev3-artifact` skill is installed once for every agent, so it carries both variants under headings that name where the agent runs.

The terminal bodies are at the Windows command-line cap. The readers rule was paid for by cutting text that the artifact steps, `AUTHORING.md` or `--help` already state.

This narrows `decisions/2026/10/03/report-path-is-storage-not-presentation.md` to terminals. A `.md` path in a brief is still storage, not presentation, everywhere.

## Risks

Guidance, not enforcement: `dev3 show-artifact` accepts any report from any agent. An agent in a terminal usually writes for the user alone, so the readers rule applies there only to artifacts meant for sharing; the share skill rechecks the text before it publishes a link.

## Alternatives considered

- **One text for both families**: the terminal agent would spend capped characters on inline blocks it does not have.
- **Apply the readers rule to every artifact**: a report a terminal agent makes for the user would lose his depth and format preferences for no reader's benefit.
