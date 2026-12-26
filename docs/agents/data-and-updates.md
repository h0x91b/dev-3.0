# On-disk data and update channels

Read before touching `~/.dev3.0/`, `src/bun/data.ts`, `src/bun/git.ts`, `src/bun/paths.ts`, `src/cli/context.ts`, `src/shared/project-storage.ts`, the updater, or any feature that needs an external binary. The five numbered on-disk rules are in `AGENTS.md`; code comments cite them by number, so keep the numbering.

## Why the layout is frozen

`~/.dev3.0/` is shared by **every installed version** on the machine: production, dev builds, side-by-side channels. A change that breaks compatibility breaks whichever version opens the directory next. It happened once (PR #486, reverted in #488: `decisions/2026/04/20/revert-project-slug-dash-escape.md`).

1. **Slug.** `projectStorageKey()` (`src/shared/project-storage-key.ts`) names `~/.dev3.0/data/<slug>/` and `~/.dev3.0/worktrees/<slug>/`. `projectSlug()` in `src/bun/git.ts` only wraps it. The POSIX result `/a/b/c` → `a-b-c` is frozen; Windows has its own sanitising branch. A proposal to change it needs a concrete migration plan that does not touch existing data on disk, discussed with the user first.
2. **Renames.** That covers `rename`, `renameSync` and `mv` on `data/*`, `worktrees/*`, `projects.json`, `tasks.json`, `sockets/*` and every sibling: at startup, in a migration hook, "just this once". An older version looks at the old path, finds nothing and silently shows an empty board.
3. **Load-time migrations.** `rawLoadAllProjects` and friends may rewrite file **contents** in place when the schema evolves (the `say` cleanup-script migration is the pattern). The path stays. A migration that cannot be done in place needs another design.
4. **CLI detection.** `src/cli/context.ts` reads `projects.json` and calls the same `projectStorageKey()`. If the two ever disagree, `taskId` auto-detection from `cwd` breaks, and with it every agent hook that relies on it.
5. **Parallel path.** Write a new file beside the old, read both, prefer the new, keep the old readable for at least N-2 versions, and put the sunset plan in a decision record before writing code. No silent in-place rewrites of the layout.

**Reading and writing `tasks.json`** goes through `src/bun/board-file-cache.ts`, behind `data.ts`. Tasks from `loadTasks` are the shared cached ones and **frozen**: never assign to one or `push` into it. `getTask` and the update calls return your own copy, frozen below the top level (`decisions/2026/12/24/parsed-board-kept-in-memory.md`). Updates that wait for the lock together share one write through `board-change-queue.ts`, so do nothing after the save inside such an update (`decisions/2026/12/24/waiting-board-changes-share-one-write.md`). On APFS a save clones the file and writes only its end; anything unproven falls back to a whole write (`decisions/2026/12/25/board-writes-clone-the-file.md`). The board is held as one piece of bytes per task, and no step of a change may go through all bytes (`decisions/2026/12/26/board-kept-as-one-piece-per-task.md`). Two suites that guard this file run on CI only, so run them by path when you change that code: `bunx vitest run --config vitest.config.bun.ts src/bun/__tests__/board-clone-write.test.ts src/bun/__tests__/board-file-cache-processes.test.ts`.

This is a promise to other *processes*, not a deprecation policy for code: inside the codebase the no-deprecation rule holds.

## Update channels: brew dependencies are not guaranteed

| Channel | What it replaces |
|---|---|
| Homebrew (`brew install` / `brew upgrade --cask dev3`) | the app **and** its brew dependencies |
| In-app updater, DMG, tarball | only the app |

The updater cannot run brew, so a dependency added after the user's first install **is missing** on those machines.

- **Never assume a brew dependency exists.** A new `depends_on` in `scripts/homebrew-tap.ts` reaches only brew users. When the binary is absent, fall back to PATH, gate the feature, or log a warning with the install command. Never crash or break an existing flow.
- **Test "in-app updated, dependency missing" explicitly.** It is the majority upgrade path, not an edge case. The tmux 3.6 pin was green on dev machines and killed every tmux spawn for updater users (v1.29.1; post-mortem: `decisions/2026/07/05/pin-tmux-3.6-vendored-keg.md`).
- **A shim in `~/.dev3.0/bin` must be excluded from that binary's own PATH resolution.** The directory comes first in PATH, so the lookup finds our shim and links it to itself (ELOOP). Dereference it, never store it as the resolved binary, and sanitize a broken shim at startup. Reference: `dereferenceTmuxShim` and `sanitizeTmuxShim` in `src/bun/tmux/binary.ts`.
- **tmux today:** the macOS app bundles its own pinned tmux and the brew keg is only the second choice (`decisions/2026/07/16/bundle-tmux-macos.md`). The Linux formula still depends on the `h0x91b/dev3/tmux@3.6` keg.
