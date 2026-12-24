# The user's own subagents are built-in roles with a name and instructions

## Context

dev3 Agent had three fixed subagent roles (`route-subagents-by-role`). Users want their own beside them: a reviewer, a test writer. The obvious design, a free tool list per definition, would need a second permission system next to the roles' own.

## Decision

- **A kind is a role under another name.** Its access (`read`, `images`, `write`) names Scout, Vision or Worker (`KIND_ACCESS_ROLE`), and that role's tools and checks apply unchanged. A kind adds a name, one sentence on when to use it, instructions and optionally a model. Instructions can never widen access.
- **No "commands but no writes" level.** A command can write a file, so the promise would be false. The form says that a read-only kind cannot run `git diff`: its parent has to hand it the diff.
- **Without its own model a kind follows its role**, a chat's choice for that role included.
- **Its own file:** `~/.dev3.0/harness-subagent-kinds.json`. Older builds never open it. Unknown keys survive a write, a definition with an unknown access or model is listed but never started, and a file dev3 cannot read is never written over. Each save names the revision it started from.
- **Nothing comes from a repository.** A definition is on this computer, for every project or for one. `.claude/agents` is neither read nor imported: tools, MCP and hooks there mean things dev3 would silently drop.
- **An agent proposes, the user saves.** `dev3 subagent propose` shows a card in the chat that ran it, and the click names only the stored proposal. It needs that chat's own proof, so a terminal agent or a shell cannot use it; subagents and foreign code are refused. A proposal cannot name a model, since that decides who pays.
- **A command, not a tool:** a tool's schema would sit in every request of every chat for something done a few times a year.

## Risks

- A subagent holds its parent's proof and could clear `DEV3_SUBAGENT` in its shell. It would still only show a card.
- A process that runs as the user can edit the file directly, as it can any other setting.

## Alternatives considered

- **A tool checklist per kind:** precise, but nobody can judge a tool list at a glance, and it has to be kept in step with the harness.
- **Markdown files per kind, as Claude Code has:** easy to share, but read from many places, and a repository's copy would need a consent after every change.
