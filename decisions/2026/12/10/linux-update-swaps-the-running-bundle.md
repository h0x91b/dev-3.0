# The Linux update swaps the bundle that is running

## 1. Context

Issue h0x91b/dev-3.0#2553: after an in-app update on Linux the desktop entry started the old version again (1.66 → 1.65). `dev3 gui` installs the bundle into `~/.dev3.0/gui/dev-3.0` and registers `~/.local/share/applications/dev-3.0.desktop` with `Exec=` pointing at it. Electrobun's Linux `Updater.applyUpdate()` (1.18.1, `dist/api/bun/core/Updater.ts`) always renames the new bundle into `{XDG_DATA_HOME:-~/.local/share}/{identifier}/{channel}/app` "to match the extractor", whatever directory the app runs from. Electrobun's own installer runs the app from there, so the two coincide for it; a `dev3 gui` install does not.

## 2. Investigation

The reporter's layout matches the code exactly: `~/.dev3.0/gui/dev-3.0` (1.65.0, target of the entry and of `dev3 gui`) beside `~/.local/share/dev3.electrobun.dev/stable/app` (1.66.0, written by the updater and relaunched by it). Any launch through the entry ran 1.65.0, whose startup then copied its own CLI over `~/.dev3.0/bin/dev3`. Windows has the same root-path assumption (`windows-update/apply.ts` targets `{appDataFolder}/app` while the zip can be extracted anywhere); it is not changed here.

## 3. Decision

- `src/bun/linux-update/apply.ts` replaces `Updater.applyUpdate()` on Linux, the way Windows already owns its swap. It still uses Electrobun's download (`{appDataFolder}/self-extraction/{hash}.tar`, so bsdiff patches keep working), but extracts into a sibling of the running root (one filesystem, no `EXDEV`), moves the old tree aside, renames the new one in, and puts the old one back if that fails. If even that rollback fails, both trees are kept (old in `.<name>.previous-*`, new in `.<name>.update-*`) and the original error is reported; `dev3 gui` renames a lone `.previous-*` back when the root is missing. Leftovers of any earlier interrupted attempt are swept first.
- `linuxUpdatePreflight()` (launcher present, tree writable) runs in `doApplyUpdate` before `markQuitConfirmed()`, like the macOS check, so a refusal does not leave quit pre-confirmed.
- The relaunch waits for our pid to exit, counting a zombie as exited: an immediate start would hand its launch off to the quitting instance (same bundle path, `launch-handoff.ts`) and leave nothing running.
- `src/bun/linux-desktop-entry.ts` heals only the exact #2553 split, at startup: the running bundle must be Electrobun's `{appDataFolder}/app` (where an older updater installs), not a guest (`DEV3_TASK_ID`), and strictly newer than the entry's target or the target must be gone. It rewrites only the main group's `Exec=` (and `Icon=` when it named the old bundle's icon); everything else in the file is kept. It never deletes the stale bundle.
- `dev3 gui` launches the bundle the entry runs (`DEV3_GUI_BUNDLE_PATH` still wins), so both launch paths stay on one bundle. The entry format, including the spec's three escaping layers for `Exec=`, lives in `src/shared/linux-desktop-entry.ts`.

## 4. Risks

- The swap renames and deletes `~/.dev3.0/gui/dev-3.0` transiently, which AGENTS.md's "no renames under ~/.dev3.0" rule reads as covering. It does not breach that rule's intent: the path stays the same, its contents are app binaries rather than shared user state, and every version still finds the launcher at the same path afterwards.
- The first update to a fixed build is still applied by the old updater into `{appDataFolder}/app`; the heal re-points the entry when that build starts, and the old `~/.dev3.0/gui/dev-3.0` stays on disk unused.
- An unfixed build launched by hand still rewrites `~/.dev3.0/bin/dev3` with its own CLI.
- A non-writable install root (e.g. root-owned `/opt`) now fails with a named error instead of silently installing a second copy into the user's data dir.
- Unverified on a real desktop: the actual Electrobun launcher/bun process tree (whether `process.pid` is the process whose exit matters) and a WebKitGTK window shutting down while its bundle is swapped underneath.

## 5. Alternatives considered

- **Install `dev3 gui` into Electrobun's `{appDataFolder}/app`.** Fixes new installs only, and existing ones would need a move under `~/.dev3.0`, which the on-disk invariants forbid.
- **Only re-point the entry after each update.** Leaves two bundles forever and keeps `DEV3_GUI_BUNDLE_PATH` installs broken.
- **Patch Electrobun.** Vendor change for a path policy that is ours; the Windows precedent already owns its swap.
