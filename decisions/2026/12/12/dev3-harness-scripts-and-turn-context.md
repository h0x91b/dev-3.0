# A dev3 task runs its project scripts headless and gets its context on every turn

## Context

A dev3 task (own harness, `Task.agentId === "builtin-dev3"`) has no terminal: no pane to run the project's setup
script in, no tmux session to run the cleanup script before teardown (the executor used to skip it), and its agent saw
neither the project env nor the dev3 protocol a terminal agent gets at launch.

## Decision

1. **Setup runs headless during preparation** (`lifecycle/dev3-setup.ts`, step `running-setup` in `executor.ts`), after
   the worktree and clone paths exist and before the description goes out as the first turn. A failure never stops the
   start: it adds a task note with the log tail first (the notes block keeps only a note's start) and the log's path, and
   raises the card's attention badge. A failure caused by the user's own Cancel reports nothing.
   The output stays in `<taskDir>/logs/setup.log` (beside the dev server's log, outliving the worktree); while it runs, a
   dev3 task shows the preparing view, which tails it through `getSetupScriptOutput` (redacted like a note).
2. **Cleanup runs headless before teardown** (`runHeadlessCleanup` in `executor.ts`) and reports through the same
   `CleanupOutcome` surfacing as the tmux run. Order: stop the turn, clean up, remove the worktree.
   Its log is `<taskDir>/logs/cleanup.log`, named in the failure note.
   `runHeadlessScript` (`lifecycle/headless-script-run.ts`) spawns the user's shell with stdin closed, both streams on
   one fd, as the leader of its own process group (`ownProcessGroup`, POSIX `setsid`). Its time limit and a cancelled
   preparation (`markCurrentPreparationTree` → `killPreparationProcesses`) both `killProcessTree` it: the group on POSIX,
   `taskkill /T` on Windows, so an `npm install` it started does not outlive it.
3. **Every turn carries the task's context** through `ConversationDeps.turnContext` (`harness-turn-context.ts`), read
   fresh per turn: `taskEnv` = `dev3TaskEnv` (`harness-task-env.ts`: dev3 defaults, the project env and `portCount` from
   the resolved, foreign-code-aware config, task identity, artifact starter, ports), applied to the agent's bash. The
   starter and ports are provisioned once per task (anew at preparation); the env is re-read every turn.
   `appendSystemPrompt` = the harness protocol (`harnessSkillBodyFor`: no panes, peek, dev server or extra agents
   until S5 gives them a tmux-free path; turns own the status, `ask_user` for questions) plus the recent-notes block.
4. **pi's terminal skills are filtered out** (`withoutTerminalSkills` in `harness/turn.ts`): a `dev3`/`dev3-tmux` skill
   found in the worktree or home would contradict the harness protocol.

## Risks

- A failing `turnContext` read starts no turn and the message's send fails loudly; nothing is consumed from the inbox.
- The system prompt changes when a note is added, so that turn misses the provider's prompt cache.
- The harness body is held to the terminal body cap (`agent-command-line-budget.test.ts`) although it travels over the
  worker pipe, so the two cannot drift in size.

## Alternatives considered

- **Run setup in a hidden tmux window**: own-harness D5 forbids a tmux server for dev3 tasks.
- **Fail the start on a setup failure**: a terminal task's agent starts after a failed setup too; the note tells it.
- **Inject the protocol once, at the first turn**: notes and env drift during a task; a session reload would lose it.
