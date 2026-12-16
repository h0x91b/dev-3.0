# Per-account environment variables

## Context

A wrapper binary or a proxy often needs its own variables per account (for example to pick a profile). Every managed account (Claude OAuth, Codex, omp, pi) can now carry extra env vars, edited in Settings → Accounts → Env. Launches go through a long-lived tmux server, which keeps the env of earlier launches in its sessions.

## Decision

Each account's env lives in its own 0600 file, `<accountsDir>/env/<kind>/<id>.json`, so an older build that rewrites `accounts.json` never drops it. Precedence at launch: preset variables, then the account env, then the project env (`src/bun/agents.ts`, `fillAccountEnv`). The dir variables `CLAUDE_CONFIG_DIR`, `CODEX_HOME` and `PI_CODING_AGENT_DIR`, plus `HOME`, `PATH` (dev3 replaces it at launch) and `DEV3_*`, are refused for every kind, compared case-insensitively. dev3's own built-in launch defaults (for example omp's `PI_NOTIFICATIONS`) win over the account env, like preset variables do.

To stop a key leaking into a later launch on another account, `otherAccountsEnvCleanup` (`src/bun/agent-accounts.ts`) maps every key any account sets to the value dev3 inherited from the shell, or to the unset marker when there is none. A launch applies it only to keys that neither the launch nor the project env already sets, so it never overrides a project key. The `getActive*SessionEnv` getters return only the selected account's env and the kind's own unsets.

## Risks

An agent without accounts, a plain terminal, and the dev server in the same tmux session can still see a key left by an earlier launch on an account. A key saved on an account and also exported in the user's shell is restored to the shell value on other accounts, not removed.

## Alternatives considered

Storing env inside `accounts.json` was dropped because older builds rewrite that file without the field. Unsetting other accounts' keys unconditionally was dropped because it erased the user's shell value and project keys. Clearing keys in every pane of the tmux server would cover plain terminals but touches sessions the launch does not own.
