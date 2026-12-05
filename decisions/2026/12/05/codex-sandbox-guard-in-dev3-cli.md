# Codex sandbox guard lives in the dev3 CLI

## Context

`decisions/2026/11/15/codex-dev3-execpolicy-rules.md` made Codex prompt before dev3 subcommands that
start a process (`pane run`, `agent spawn`, `dev-server start`). The rules live in
`<CODEX_HOME>/rules/dev3.rules`, which is account-wide, so Codex Bypass presets
(`danger-full-access`) prompted for them too. Bypass users expect no prompts.

## Investigation

Checked with Codex 0.173:

- `-a never`, `--dangerously-bypass-approvals-and-sandbox` and a granular approval policy with
  `rules=false` all turn a `prompt` rule into a hard rejection; none skips it.
- `--ignore-rules` exists only in `codex exec`, not in the interactive launch dev3 uses.
- Codex also loads `<worktree>/.codex/rules`, but one worktree can hold several agents of different
  modes that come and go, and a per-worktree file cannot follow them. Rejected.
- Codex sets `CODEX_SANDBOX=seatbelt` for commands run inside its sandbox (workspace-write). It is
  absent under danger-full-access and for a command the user approved to run escalated.

## Decision

The CLI decides. `codexSandboxRefusal` (`src/cli/codex-sandbox-guard.ts`), called in `src/cli/main.ts`
after help and version routing, refuses any command outside `DEV3_AUTO_APPROVED_SUBCOMMANDS` when
`CODEX_SANDBOX` is non-empty. It exits with `CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED` (53) and
tells the agent to re-run with `sandbox_permissions="require_escalated"`; Codex then asks the user, and
the approved run has no `CODEX_SANDBOX`, so it passes. `hook` and `statusline`, which the harness runs, are
exempt. `stats <sub>` and `approvals list` joined the allowlist per subcommand, so a new `stats`
subcommand is guarded by default. The execpolicy writer, `cliCommandSpecs()` and their tests are
deleted; `removeCodexDev3Rules` (`src/bun/codex-rules-cleanup.ts`) deletes an old `dev3.rules` only
when it starts with dev3's header.

## Risks

- In Standard the prompt depends on the model asking for escalation. If it does not, the command
  does not run, so the sandbox still holds.
- An agent can unset `CODEX_SANDBOX`. The guard stops accidental bypass only, like the rules did.
- Whether the Windows Codex sandbox sets `CODEX_SANDBOX` is not verified; if not, the guard is inert there.

## Alternatives considered

- Keep the rules and ask Bypass users to delete them: account-wide file, breaks the Standard protection.
- Per-worktree rules or per-launch rules files: see Investigation.
- A launch flag that skips rules: none exists.
