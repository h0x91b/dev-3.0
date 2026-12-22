# Claude model access comes from Claude Code's own cache in `.claude.json`

## Context

An enterprise Claude org can switch a model off. Claude Code then leaves it out of `/model` and runs a `--model claude-opus-5-6[1m]` launch on another model (the org default `claude-sonnet-5-5` in the session that found this), with only a one-line notice. The launch picker's per-account model check (`resolveModelAvailability`) only knew CLIs with a model-list command. Claude Code has none, so every Claude preset looked available.

## Investigation

Claude Code 2.1.355 keeps `modelAccessCache`, an array of `{ apiName, entitled }`, in the login's `.claude.json`. On the enterprise login, `claude-opus-5-6` and `claude-sonnet-5-6` were `entitled: false`, as were some older ids; a Pro login had an empty array. It is not documented. dev3 already treats `*Cache` keys there as login-bound (`CLAUDE_LOGIN_CACHE_KEY` in `seedClaudeJson`), so a seeded account never inherits another login's cache.

## Decision

`src/bun/claude-model-entitlements.ts` reads `modelAccessCache` and returns the not-entitled ids. `resolveClaudeModelAvailability` in `src/bun/agent-available-models.ts` reads the file of the picked login (`claudeLoginStateFile` in `agent-accounts.ts`) and flags a preset model when its base id (the `[1m]` suffix dropped) is denied and no other preset with that string runs on a login or backend of its own. `notEntitled` makes the picker say "Not on this account". Only `apiName` and `entitled` are used; nothing from the file is logged.

## Risks

The format is internal and may change. An unknown shape, a missing key, or a missing or unreadable file reads as `unknown` and nothing is greyed, so a change only switches the feature off. The cache can be stale until Claude Code runs again on that login. Nothing is judged under Auto, on a third-party backend, for an API profile, or when the app env moves the login's folder or backend. Rarer setups that move a launch off its login (a project env or settings file switching to Bedrock, a wrapper command) are not detected; there a model may be greyed that would run. Like Codex, a preselected greyed preset can still be launched.

## Alternatives considered

Asking the API for the org's models needs the login's token, which dev3 must not read. Parsing `claude` output after launch is too late to help the picker. Leaving it alone keeps the silent fallback.
