# Unsaved edits of a saved thing survive a crash

## Context

The unsent-text store (`decisions/2026/12/27/unsent-text-on-disk.md`) covered messages and the New Task form. Editors with a Save button did not use it: a kill lost the description of a task, an edited draft, an overview, an automation's prompt, a subagent's instructions, a project's scripts and prompts.

## Decision

`src/mainview/unsent-edits.ts` keeps each open editor in the same store, under kind `saved-edit` (`edit` is a chat message being edited; a second registration of a kind now throws) and a slot of its own, so two windows editing one thing never overwrite each other. Save and Cancel remove it. What a restart or a closing panel cut off is offered to the next editor of the same thing, with a toast; nothing is saved until the user presses Save. A task's description opens its editor by itself, because nobody remembers which task it was in. Things that are not tasks use the `new-task` owner, the only one the closed-task sweep leaves alone.

The two global prompts have no Save button. They now also save one second after the last key (`useSaveOnPause`), not only on blur.

A closing page said goodbye and then beat once more, because browsers fire `visibilitychange` after `pagehide`. The host took it for alive for three minutes and offered none of its text to the next page, the New Task form included. It now stays silent after its goodbye.

A discard of the project settings now also resets the review and coordinator prompts: they stayed in the form before, and would now have come back.

## Risks

- Words win over a newer saved version: an agent may have changed the description meanwhile. The user sees both only if they cancel.
- Project environment values are left out on purpose, not to copy secrets to a second file. The settings of one worktree, an automation's schedule and short titles are left out too.

## Alternatives considered

A slot per thing (rejected: two windows would need a merge of long texts); saving the thing itself while typing (rejected: a half-written script would run).
