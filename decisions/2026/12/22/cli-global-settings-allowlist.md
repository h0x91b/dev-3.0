# `dev3 settings`: two global switches from the CLI, user or coordinator only

## Context

Global settings could only be changed in the app: `dev3 config` writes `.dev3` project files and `dev3 projects set` writes the project registry. The statusline switches `statusLineHideUsage` and `statusLineShowAccount` are useful to script.

## Decision

`dev3 settings get|set` reaches only the keys in `GLOBAL_CLI_SETTINGS` (`src/shared/global-cli-settings.ts`). A write needs the user (no task context) or a coordinator, the rule of `decisions/2026/11/16/cli-project-settings-user-or-coordinator.md`; any other task gets exit 62. `setGlobalCliSetting` (`src/bun/rpc-handlers/settings-config.ts`) loads, patches and saves inside the settings write queue, then pushes `globalSettingsUpdated`. The push is required: the Settings screen saves its whole snapshot, so without it the next toggle there would undo the CLI change. It refuses to write over an unreadable `settings.json`, which would otherwise be replaced by defaults.

Unlike `dev3 projects set`, a value with no effect yet (either switch while rate-limit tracking is off, the account while the segment is hidden) is stored, not refused: its toggle stays visible in Settings, and it takes effect once the other switch changes.

## Risks

As with `dev3 projects set`, the caller check stops mistakes, not a hostile agent, which can already edit `settings.json`. Every key added to the list becomes reachable by agents, so telemetry, approval and account settings stay out.

## Alternatives considered

- Every global setting: rejected, because it hands agents the approval and telemetry switches, and many keys have side effects that `saveGlobalSettings` applies.
- `dev3 config set --global`: rejected, because `config` means `.dev3` files a repository can carry.
