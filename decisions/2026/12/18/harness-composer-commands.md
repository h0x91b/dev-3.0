# Composer commands and skills in a dev3 task

> Partly superseded on 2026-12-20 by `decisions/2026/12/20/harness-skill-mentions-at-caret.md`: skill suggestions now open for a `/` token at the caret anywhere in the message; commands still only at its start.
> `/reload-skills` and how the skill list stays fresh: `decisions/2026/12/22/harness-skill-list-refresh.md`.

## Context

H8 item 6 asked for skill autocomplete in the harness composer and working built-in commands. pi's SDK runs no slash commands of its own on `session.prompt`; it only expands `/skill:name args`, and only when the text starts with it (`AgentSession._expandSkillCommand`).

## Investigation

pi 1.7.0 stores the expanded text as the user message: `<skill name="…" location="…">\n…\n</skill>` then `\n\nargs`. `session.compact(instructions)` summarizes on its own, but throws "Nothing to compact" while the conversation is shorter than `compaction.keepRecentTokens` (20k by default). The contract scenario `composer-commands` sets that to 1 to compact a fake conversation.

## Decision

- The composer runs `/compact`, `/usage` and `/model` itself (`harness/composer-commands.ts`, `HarnessComposer`), and suggestions open only for a `/` that starts the message, where pi expands skills. Skills are the ones a turn loads (`harness/skills.ts`), minus any without a description, which pi skips (`loadSkillFromFile`). Both lists are ranked by the launch dialog's `filterSkills`, and the menu shows 8 entries, commands first, until the user types more. `/thinking` joined them later, and `/model`, `/thinking` and `/usage` now open the settings chip (`harness-composer-settings-chip`).
- `/compact` is a turn: `HarnessTurnRequest.compact` makes `turn.ts` call `session.compact` instead of `session.prompt`, so the lock, ledger and board move as for any turn. `turn-started.compact` and `runningCompact` show "Compacting" instead of a message bubble, and the transcript reads pi's `compaction` entry as a divider.
- `/usage` reads the session file (`readHarnessUsage`) and counts what the meter counts: replies, codemode tool results, compaction and branch-summary calls, and subagents by their own `billing` (an `api` child shows even under a subscription parent). It leaves out the cost of replies on a subscription sign-in (`isSubscriptionSignIn`). The context window comes from the model list (`HarnessModelInfo.contextWindow`).
- The transcript collapses pi's expanded skill block back into `/skill:name args` (`collapseSkillCommand`), so the user sees what they typed.

## Risks

The collapse depends on pi's skill block format; if a pi upgrade changes it, the bubble shows the whole skill file again, and the transcript test pinning the format fails. A `/compact` on a short conversation ends with pi's "Nothing to compact" as the turn's error.

## Alternatives considered

- Letting `/compact` travel as a prompt for an extension to catch with an `input` handler: it would bypass the composer's refusal while a question or approval waits, and it would put the command into the session.
- Storing the unexpanded command in the ledger to show it: a second source for user text. Collapsing the stored block keeps the session file as the only source.
- Reusing `useSkillAutocomplete` and `SkillAutocompleteDropdown`, as H8 asked: the hook opens on any `/` or `$` word anywhere in the text, inserts `/name` without `skill:`, and lists the claude, codex and project dirs. pi expands only a leading `/skill:name` from `~/.agents/skills`, so every one of those would offer a command that does nothing. The composer keeps its own token rule and listbox (Artifact kit `.popover`) and shares the ranking (`filterSkills`).
