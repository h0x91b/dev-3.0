# Antigravity accounts: one HOME per account

## Context

agy has no config-dir variable: its login, conversations and settings all live under `$HOME/.gemini/antigravity-cli`, so HOME is the only lever that separates two logins. On macOS agy keeps the login in the Keychain unless `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1` moves it to `antigravity-oauth-token` (a JSON file with `token`, `auth_method`, `id_token_email`). agy also has no login subcommand: its first interactive run asks to sign in. Users already start agy through their own wrappers, some of which override HOME themselves.

## Decision

An account is `~/.dev3.0/agent-accounts/agy/<id>/` (own `agy-accounts.json`, so older builds that rewrite `accounts.json` keep it) whose `home` is a real owner-only dir linking the real home, except `.gemini`, which is a real dir linking the real `~/.gemini` except the account-owned `antigravity-cli` (`scaffoldAgyAccountHome`). Every agy launch on an account, with any binary or wrapper, gets `HOME`, `AGY_CLI_FORCE_FILE_TOKEN_STORAGE=1`, `DEV3_AGY_ACCOUNT_DIR` and `DEV3_AGY_ACCOUNT_ID` (`getActiveAgySessionEnv`), while a system-login launch unsets them and `taskSessionEnv` keeps the account HOME out of the tmux session env. Identity is `id_token_email` of the token file only, and a re-login signs in inside a fresh staging dir that `completeAgyLogin` moves into the account once verified, so a failed or foreign sign-in never touches the saved token. Auto reads the `gemini-*` limit windows for Gemini models and `3p-*` for the rest, with reservations and hysteresis kept per quota family (`routingScope` in `src/bun/account-router.ts`).

## Risks

An account does not see the user's own `~/.gemini/antigravity-cli` settings. A wrapper that overrides HOME on top of the account HOME loses the account (the preset-HOME pin is the supported form). The shell left behind after agy exits in a pane keeps the account HOME. The system login's email is not readable when its token is in the Keychain, so it stays out of Auto. `dev3 statusline agy` and the hooks run under the account HOME but read the account database for the data root (`agyDev3Home`), and the account home links `.dev3.0`, so limits and hooks still land in the real one. Managed agy accounts rely on POSIX symlinks and HOME, so they are off on Windows: `prepareAgyLogin` refuses, `getActiveAgySessionEnv` returns nothing, and the UI hides Add account there.

## Alternatives considered

Only overriding HOME for plain `agy` was dropped: wrappers are the common case and would silently stay on one login. Copying the real home was dropped: it duplicates large trees and goes stale. Reading the Keychain was dropped: it prompts and gives dev3 a token it has no use for. Putting HOME in the command line (`env HOME=… agy`) was dropped: the hook splice assumes the agent binary is the first token.
