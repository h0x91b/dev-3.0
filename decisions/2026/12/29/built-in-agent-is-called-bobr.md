# dev3's built-in agent is called Bobr

## Context

"dev3 Agent" (`decisions/2026/12/21/dev3-agent-user-facing-name.md`) told the agent from the app, but it is a description, not a name, and people still mixed the two up. The user chose **Bobr**, and ruled that the bare name says nothing to a newcomer: what it is must be written with it. He may rename it again.

## Decision

- The full name is "Bobr, dev3's built-in agent". It stands wherever the name is alone or may be new: settings, accounts, the agent picker (second line), an empty chat, dialogs, errors, CLI output, doc headings. Plain "Bobr" only where the surface has already said it: chat tabs, cards, shortcuts, text inside its own page or chat. "Bobr Harness" is for technical texts.
- `src/shared/own-agent-name.ts` holds the name once and the description once per language; dictionaries, CLI, skills and host errors read them as template strings. A rename changes that file, plus grammar where a new description needs it.
- The name is never translated or declined. Russian puts the description in brackets after an oblique case ("в чатах Bobr (встроенный агент dev3)"), so neither has to be declined.
- Nothing stored or read by a machine changed: `builtin-dev3`, `harness*` and `experimentalOwnHarness`, `<settings:…>` names, extension API, telemetry, tip ids, exit codes. The agent family in a vent stays `"dev3 Agent"`: an older app refuses any other value from a newer CLI, and reports group by it.
- `withFormerAgentNames()` lets search in Settings, the command palette, the shortcut list and the `agent:` filter find it by "dev3 Agent" and "harness", so a saved filter keeps working.
- Users learn of it from one line in What's new. No dialog.

## Risks

A log line or error that somebody greps for by the old name reads differently now. Code comments and test titles still say "dev3 Agent": sweeping them would touch some 300 files beside five open branches.

## Alternatives considered

- A `{agent}` variable filled in by `t()`: a missing one shows only at run time, and every other reader of the dictionaries would need it too.
- The full name everywhere, tabs and cards included: it does not fit, and repeats what the page already says.
