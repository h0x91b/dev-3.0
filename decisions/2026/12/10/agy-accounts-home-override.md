# Antigravity accounts: one HOME per account

## Context

agy has no config-dir variable: its login, conversations and settings all live under `$HOME/.gemini/antigravity-cli`, so HOME is the only lever that separates two logins. On macOS agy keeps the login in the Keychain unless `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` moves it to `antigravity-oauth-token` (a JSON file with `token`, `auth_method`, `id_token_email`). agy also has no login subcommand: its first interactive run asks to sign in. Users already start agy through their own wrappers, some of which override HOME themselves.

## Decision

An account is `~/.dev3.0/agent-accounts/agy/<id>/` (registry in its own `agy-accounts.json`, so older builds that rewrite `accounts.json` keep it). Its HOME is `<dir>/home`, a real owner-only dir: it links every entry of the real home except `.gemini`, which is a real dir linking every entry of the real `~/.gemini` except `antigravity-cli`, a real dir the account owns (`scaffoldAgyAccountHome` in `src/bun/agent-accounts.ts`). Links are added on every launch and sign-in, only where the name is free; nothing existing is replaced or removed. Real home is `os.homedir()` of the bun process, never an account home.

Every agy launch on a managed account, with any binary (plain `agy` or a custom wrapper path, which keeps the agy family), gets `HOME=<dir>/home`, `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, `DEV3_AGY_ACCOUNT_DIR=<dir>` and `DEV3_AGY_ACCOUNT_ID=<id>` (`getActiveAgySessionEnv`, applied in `src/bun/agents.ts`). Applying it to every binary is deliberate: native account selection must work for every user, whatever wrapper they run. A wrapper contract follows: a wrapper that needs its own handling reads `DEV3_AGY_ACCOUNT_DIR` and `DEV3_AGY_ACCOUNT_ID` and must keep the HOME it was given. The sign-in flow (Add account, sign in again) additionally sets `DEV3_AGY_ACCOUNT_LOGIN=1`; a task launch or a resume never sets it, and every other agy launch unsets it. A launch on the system login unsets all four markers and does not touch HOME; with no managed account nothing changes at all.

HOME cannot be unset, so it must not outlive its launch: the agent runs from a per-pane script that exports the env, but the same env also becomes the tmux session environment that every later pane of the task inherits. `taskSessionEnv` drops the account's HOME and markers from the session env, so a later shell, another agent or a system-login agy in the same task keeps the user's HOME.

Identity is `id_token_email` of the account's token file and nothing else; no file or no email means "not signed in", and Auto never picks it. Auto matches limits to an account by email (the dump's `email`; its file name is a hash of it) and reads the `gemini-*` windows for a model slug starting with `gemini` (or none) and the `3p-*` windows for any other model. Resume reuses the account recorded on the pane, because the conversation lives in that account's dir. A preset that sets its own HOME pins it, as a preset's `CODEX_HOME` does.

## Risks

An account does not see the user's own `~/.gemini/antigravity-cli` settings. A wrapper that overrides HOME on top of the account HOME loses the account (the preset-HOME pin is the supported form). The shell left behind after agy exits in a pane keeps the account HOME. The system login's email is not readable when its token is in the Keychain, so it stays out of Auto. `dev3 statusline agy` and the hooks run under the account HOME but read the account database for the data root (`agyDev3Home`), and the account home links `.dev3.0`, so limits and hooks still land in the real one.

## Alternatives considered

Only overriding HOME for plain `agy` was dropped: wrappers are the common case and would silently stay on one login. Copying the real home was dropped: it duplicates large trees and goes stale. Reading the Keychain was dropped: it prompts and gives dev3 a token it has no use for. Putting HOME in the command line (`env HOME=… agy`) was dropped: the hook splice assumes the agent binary is the first token.
