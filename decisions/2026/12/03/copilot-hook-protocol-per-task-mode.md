# The Copilot hook picks the protocol by task mode

## Context
`decisions/2026/11/08/agent-protocol-per-task-mode.md` left two places on the worktree text: the installed `SKILL.md` files and the Copilot `sessionStart` hook. Its prompt notice (`withSharedFolderNotice`) tells a shared-folder agent that its rules win, but the hook still handed Copilot a body that told it to rename a branch and that approval destroys its worktree. The sections outside the mode-dependent five also said "worktree" in both modes (attention, show-image, agent spawn), and the CLI help said "the current worktree's task".

## Decision
`dev3 hook copilot` reads the project and task from the data files (`readProjectDirect`, `readTaskDirect`) and answers with `skillBodyFor("generic", taskProtocolMode(...))`. It falls back to the worktree body when either is missing or unreadable, so an offline or unknown task still gets a protocol. The generic sections and the CLI help now say "your current task", "same folder", and "files are copied to the project's shared images" (they live in the project's `shared-images/`, not in any worktree). The coordinator skill says "run it here".

## Risks
The installed `SKILL.md` files still embed the worktree body. Their descriptions trigger only inside dev3-managed worktree paths, so a shared-folder session loads them only when asked; the prompt notice still covers that case. Copilot also keeps the prompt notice, which now repeats the hook's rules.

## Alternatives considered
A third, mode-neutral body for the installed skill: it adds text to a capped body (`src/bun/__tests__/agent-command-line-budget.test.ts`) for a file the trigger keeps out of shared-folder sessions. Neutral wording in the hook: the hook can read the task, so the exact body is cheaper and more precise.
