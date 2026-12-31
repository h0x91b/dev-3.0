# Agent protocol, shipped skills and CLI exit codes

## Skill injection

At every startup the app installs the **dev3 skill** into agent config directories (`~/.claude/skills/dev3/`, `~/.codex/skills/dev3/`, …). The generated `SKILL.md` files are overwritten on each launch: **never edit them**. The text is composed in `src/shared/agent-skill-content.ts` (one body per harness family, through `skillBodyFor`) and written by `src/bun/agent-skills.ts`. The `allowed-tools` frontmatter sets auto-permitted tools: omitted means the user's normal permissions, `allowed-tools: Bash` means Bash only.

Differences between agents (hooks, skill variants, CLI flags, integrations) are tracked in `agent-support-matrix.md`. Update it when you add or change agent-specific behaviour.

## The protocol body is capped: adding a section means removing one

The same text is injected as the system prompt at launch, and for every agent except Claude it travels **on the command line**. Windows stops at **32 767 characters**: `CreateProcess` refuses, and PowerShell reports `ApplicationFailedException` naming neither the length nor the argument. A body that grew to about 34 000 characters once stopped every agent from launching on Windows, with an error that looked like a quoting bug.

- `src/shared/agent-command-line-budget.ts` owns the numbers: `WINDOWS_COMMAND_LINE_LIMIT`, `AGENT_COMMAND_LINE_RESERVE` (room for the user's task description) and `AGENT_SKILL_BODY_LIMIT`, derived from both.
- `src/bun/__tests__/agent-command-line-budget.test.ts` checks each composed body against the cap **on both platforms** (the Windows wording is longer) and the whole `resolveAgentCommand` line for **every** agent with a full-size task.
- When it fails, **cut prose; do not raise the cap.** Raising it moves the failure into the OS, where there is no message. A new adapter adds its command to that test's `AGENT_COMMANDS`.
- Nothing else warns you: POSIX has no comparable limit, so a body written on macOS looks fine until Windows refuses to launch.

## Questions to the user and coordinator autonomy

Before you change `ask_user`, the coordinator brief (`src/shared/types/prompts.ts`) or anything that decides when an agent asks, read `decisions/2026/12/27/human-attention-is-the-scarcest-resource.md`. It says what is decided, only proposed, and not built yet. The rule that no change may break: silence, a dismissal or past answers never give an agent more rights.

## Bobr's background waits

Use `bash` with `background: true, restartable: true` only for a read or wait that changes nothing, such as `gh run watch`. Start the build separately and mark only the wait. If unsure, leave it off. `service: true` is for a server or endless watcher: it stops on quit and is not restarted, even with both marks. Keep this guidance in the static tool definition, not a changing per-turn prompt.

## CLI exit codes

Public `dev3` exit codes are a documented contract.

- Define them only in `src/shared/cli-exit-codes.ts`; every non-zero code is unique.
- Never inline a non-zero exit number in `src/cli/`.
- Update `docs/cli-exit-codes.md` and `src/cli/__tests__/exit-codes.test.ts` whenever a code is added or changed.
