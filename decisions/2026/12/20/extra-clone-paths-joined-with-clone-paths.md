# extraClonePaths: a personal clone list joined with clonePaths

## Context

Each config key comes from the first file that sets it. Inside a task worktree the worktree's committed `.dev3/config.json` outranks the main checkout's `config.local.json`, so a repo that commits `clonePaths` silently hid a user's personal list in every task, while Project Settings (resolved from the main checkout) still showed it.

## Decision

New key `extraClonePaths` (`src/shared/config-schema.ts`, flags `unionAcrossLayers` and `trustedLayersOnly`). `applyConfigCascade` in `src/bun/repo-config.ts` joins every layer's list, lowest first, deduplicated by `unionClonePaths` (`src/shared/clone-paths.ts`, which treats `./x`, `x` and `x/` as one path). `runCowClones` copies `effectiveClonePaths`: the resolved `clonePaths`, then `extraClonePaths`. `clonePaths: []` turns off only the shared list. Any layer may set it; `saveConfigToWinningLayer` always writes it to `config.local.json` and `migrateProjectConfig` never moves it into git. A foreign-code worktree's layers cannot supply it (`TRUSTED_LAYERS_ONLY_CONFIG_KEYS`, which replaced `COMMAND_BEARING_CONFIG_KEYS`): copying runs nothing, but a PR's list could pull `.env` or credentials into a worktree its code reads.

## Risks

Project Settings edits only `config.local.json`'s own list and lists entries other files add as read-only text (`inheritedExtraClonePaths` in `project-controller.tsx`). Seeding the form with the resolved union instead copied a committed list into a new `config.local.json` on any unrelated save, and let users "remove" a committed entry that came back in tasks. The Settings warning compares only the main checkout's two files, so a task branch that changes the committed list is not reflected.

## Alternatives considered

`clonePaths` merging across layers like `env`: rejected, since nobody could then remove a committed entry and `[]` (cloning off) would lose its meaning. Letting every `config.local.json` outrank every committed file: rejected, since it changes the order for every key, scripts included, and would let a stale personal `setupScript` beat a branch's committed change.
