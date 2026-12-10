# bun checks the writes that have a checkable value

## Context

`decisions/2026/12/09/extensions-run-with-honest-full-trust.md` (item 4) makes bun validate value-checkable writes as
its own boundary, because extension code and remote browsers reach the same RPC surface as dev3's own renderer. Two
writes took a value the renderer chose and used it as is: `saveGlobalSettings` stored `externalApps` that `openInApp`
then launches, and `saveRepoConfig` / `saveLocalConfig` wrote `.dev3/config*.json` (and, with `autoCommit`, a git
commit) into whatever `worktreePath` the caller named.

## Investigation

- Every renderer save sends its whole settings snapshot, including a half-filled "Open in…" row the user is still
  typing (`settings-sections/controller.tsx`, `persistGlobalSettings`). Refusing a save over one bad entry would fail
  unrelated toggles.
- "Detected" cannot be checked at write: a name being typed is legitimately not an installed app yet, and `open -a`
  already refuses an app that is not installed. Any installed app passes such a check, so it would stop nothing.
- The id-taking writes were audited: labels, epics, custom columns and attached repos already refuse unknown ids.
  Spaces accept an unknown project id but only store a dangling reference; left alone, because project removal
  calls `setProjectSpaces` for a project that may already be gone.

## Decision

- `src/shared/external-apps.ts` defines a launchable app: a plain app name (no `/`, no leading `-`, no control
  characters), a non-built-in id, the first of each id, at most 50. `saveGlobalSettings` stores only those
  (`externalAppsToStore`, dropped with a warning, never refused); `knownExternalApps` in `app-handlers.ts` filters the
  stored list again before `openInApp`, because older versions write the file unchecked. The renderer's
  `normalizeExternalApps` uses the same filter.
- `projectConfigDir` (`src/bun/project-config-dir.ts`): the four repo-config RPCs and the CLI's `config.set`,
  `config.unset`, `config.show` and `config.export` accept only the project's own path or the worktree of one of its
  tasks (same folder by resolved or real path, returned as stored), and refuse anything else with "Not a worktree of
  this project".
- `assertWriteStaysInside` (`src/bun/confined-write.ts`): every config write and the `.gitignore` append refuse a
  symlink in the path (`.dev3`, the file, `.gitignore`) that leads out of the checkout or is broken. A reviewed
  branch controls those files, so a committed `.dev3 -> ../elsewhere` must not turn a save into a write elsewhere.
- Settings → Workspace says under the field when an app name would be dropped (a path, a leading `-`).
- Execute-by-design methods (`updateProjectSettings` scripts, `saveAgents`, `setAgentBinaryPath`, `getPtyUrl`,
  automations, agent messages) are out of scope: a script or a command line has no valid value to check.

## Risks

- A row whose app name is a path is not saved; the field says so. `openInApp` already refused it before.
- Renderer code can still add any installed app by name and open it by id. That is the full-trust residual, by design.

## Alternatives considered

- Refuse the whole save on a bad entry: rejected, it fails unrelated toggles while a row is half filled.
- Check `open -Ra` at write: rejected, see Investigation.
- Accept `.app` paths, which `open -a` takes: rejected. A path launches any bundle anywhere, a `.app` committed in a
  reviewed branch's worktree included; a name only reaches apps LaunchServices already knows.
- Confine `openInApp` paths to project worktrees: not done here; paths are a read-side launch, not a write, and the
  menus also open project roots and files whose ownership would need its own audit.
