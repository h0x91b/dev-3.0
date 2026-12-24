# A QA scope owns HOME and refuses real agent programs

## Context

Agents that checked the app through `dev3 dev-server` kept reaching the user's real home. With `DEV3_QA_SCOPE` set and `CLAUDE_CONFIG_DIR` pointing at an empty folder, a real Claude still ran in the real `~/.claude` on the real account, and every start installed the branch's unreleased dev3 skills for all of the user's agents.

## Investigation

- **`CLAUDE_CONFIG_DIR` was dropped by us.** The dev-server passes it on, but an app started inside a dev3 pane runs `resetEnvFromDev3Pane` first, which deletes every key outside a short base list. The record that added it (`rebuild-env-when-started-inside-a-dev3-pane`) names this exact risk. Claude then used its default, `$HOME/.claude`.
- **`HOME` is refused by `src/shared/dev-server-env.ts`** for every project, because the wrapper script and the user's devScript resolve through it. That is right for a generic command, so the block stays and the scope sets HOME further in, for the app only.
- **The scope kept `HOME` real on purpose** ("the agent's own dev3 CLI, git and module resolution read it"). With the scope's data root inside its own home, none of that needs the real one.

## Decision

`scripts/qa-scope.ts` puts HOME, TMPDIR, the XDG folders, `CFFIXED_USER_HOME` (what macOS frameworks read) and the /tmp scratch root in the scope. The app starts from an allowlisted environment (`qaLaunchEnv`), so no config folder, API key or SSH agent of the caller's shell gets in.

Agent programs are refused in three places, all in `src/shared/qa-scope.ts`: a generated folder first on PATH holds a refusal per agent name; the spawn wrapper swaps an agent program for that file whatever path names it; and a launch must run a file from the caller's stand-in folder (`DEV3_QA_AGENTS_DIR`), checked before a task is moved. The launch check is an allowlist, because a wrapper, `npx` or a renamed binary has no name to deny. `security` is stubbed too: agent logins live in the macOS keychain, which no HOME redirects.

A scope runs headless on every platform unless `DEV3_DEV_HEADLESS=0`. A window over the user's screen is not something an agent's check should cause, and WebKit keeps its data where HOME cannot be trusted to move it.

`src/bun/__tests__/qa-scope-real-home.test.ts` boots the app against a stand-in home and fails when a byte in it changes or an agent program found there starts.

## Risks

- This is redirection, not an OS sandbox. A stand-in that names the real home in full can still open it.
- `DEV3_QA_SCOPE` off (`bun run dev`, a plain `dev3 dev-server start`) is unchanged and still installs skills into the real home. Only the `debug-ui` skill steers agents away from it.
- With `DEV3_DEV_HEADLESS=0` the desktop window is best effort: whether WebKit's helper processes follow `CFFIXED_USER_HOME` was not measured.
- `resetEnvFromDev3Pane` still drops `CLAUDE_CONFIG_DIR` outside a scope, on purpose.

## Alternatives considered

- **Keep `CLAUDE_CONFIG_DIR` through the reset.** Covers one agent and one variable; skills, trust entries and other agents still go to HOME.
- **Allow `--env HOME=...`.** Breaks other projects' dev servers and leaves safety to each agent's memory.
- **Scope every `dev3 dev-server start` of this repo.** The Dev Server button is the user's own flow and must keep showing the real board.
- **`sandbox-exec` around the app.** macOS only, deprecated, and Codex cannot nest its own sandbox in it.
