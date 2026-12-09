# Codex sandbox guard lives in the dev3 CLI on macOS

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
- In the Codex source (rust-v0.173.0, `codex-rs/core/src/sandboxing/mod.rs`) the variable is set only
  under `#[cfg(target_os = "macos")]` and only for the Seatbelt sandbox. The Linux and Windows
  sandboxes do not set it.

## Decision

Three rules shaped it:

- No shared per-worktree file that tracks which agents are live: agents of either mode start and
  stop in any order, so such a file goes stale.
- Prefer a stateless check made by each process from its own environment: the CLI reads
  `CODEX_SANDBOX` at call time and keeps no state between calls.
- Where a platform gives no such signal, keep the old mechanism there instead of guessing.

A hybrid by platform, one entry point `syncCodexDev3Rules` (`src/bun/codex-rules.ts`).

- **macOS.** The CLI decides. `codexSandboxRefusal` (`src/cli/codex-sandbox-guard.ts`), called in
  `src/cli/main.ts` after help and version routing, refuses any command outside
  `DEV3_AUTO_APPROVED_SUBCOMMANDS` when `CODEX_SANDBOX` is non-empty, and every command when
  `--instance` was given (the old rules always prompted on it). It exits with
  `CLI_EXIT_CODE_CODEX_SANDBOX_APPROVAL_REQUIRED` (53) and tells the agent to re-run with
  `sandbox_permissions="require_escalated"`; Codex then asks the user, and the approved run has no
  `CODEX_SANDBOX`, so it passes. `statusline` and the existing `hook` subcommands pass (they start no process; a future one is guarded by default); `remote`, `gui` and `update`
  pass only with a literal `--help`. dev3 deletes `rules/dev3.rules`, only when it starts with dev3's header.
- **Linux and Windows.** The guard is an env check, so it stays inert there, and dev3 writes
  `rules/dev3.rules` as before. Bypass still prompts on those platforms; that is accepted.
- `stats <sub>` and `approvals list` joined the allowlist per subcommand, so a new `stats` subcommand
  is guarded by default. Both Claude's and agy's allowlists and the Linux/Windows rules follow the list.

The sync runs in `ensureCodexConfigFile` before the Codex version probe when `~/.codex` exists (a
failed probe must not skip it; without that folder only after Codex is found), at startup for every managed account home (a resumed pane without an agent record sets
`CODEX_HOME` without going through `ensureCodexAccountHome`), in `ensureCodexAccountHome`, and in
`applyCodexAccountEnv` (`src/bun/agents.ts`) for the home a launch actually gets: a preset's own
`CODEX_HOME`, else the account home, else the project's `CODEX_HOME`, resolved from the task folder.
A `dev3.rules` without dev3's header, or one dev3 cannot read, is the user's and is never overwritten.

## Risks

- In Standard on macOS the prompt depends on the model asking for escalation. If it does not, the
  command does not run, so the sandbox still holds.
- An agent can unset `CODEX_SANDBOX`. The guard stops accidental bypass only, like the rules did.
- A `CODEX_HOME` set outside dev3 (shell env, a legacy pane) is not synced until a dev3 path touches it.
- An older dev3 build running on the same macOS machine (for example production next to a dev build)
  rewrites `rules/dev3.rules` on its own start, so Bypass prompts again until that build is updated.

## Alternatives considered

- Keep the rules everywhere and ask Bypass users to delete them: account-wide file, breaks the Standard protection.
- Per-worktree rules or per-launch rules files: see Investigation.
- A launch flag that skips rules: none exists.
- Detect the Linux sandbox through `/proc/self/status` (`NoNewPrivs`, `Seccomp`): containers and
  services with `NoNewPrivileges` would refuse the approved escalated run too, and Windows has no signal.
