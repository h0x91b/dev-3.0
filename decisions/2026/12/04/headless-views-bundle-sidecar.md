# Headless `dev3 remote` finds the desktop app's UI through a sidecar

## Context
The desktop app copies its compiled CLI into `~/.dev3.0/bin/`, away from its bundle. Headless `dev3 remote` looked for a flat `dist/` beside the binary (the brew/tarball layout) and never for the app's Electrobun layout, so on Windows (and for any app-installed CLI) it served nothing (h0x91b/dev-3.0#2499).

## Decision
When the app installs the CLI it also writes `~/.dev3.0/bin/dev3-bundle.json` = `{ viewsDir, commit }` (`writeBundleSidecar`, `src/bun/index.ts`, same managed-CLI guard as the copy). `src/bun/headless-views.ts` reads it only when `commit` equals the binary's own `BUILD_COMMIT`, ranks it after the `dist/` shipped beside the binary and before the dev/CWD fallbacks, and understands both layouts: flat `dist/` (workers inside) and `views/mainview/` (workers in `../workers`).

The app writes the sidecar only when the CLI copy itself landed (`installManagedCli`, `src/bun/managed-cli-install.ts`): Windows refuses to replace a running `dev3.exe`, and stamping the old binary with the new commit would make it reject its own UI. A non-git build's placeholder commit `unknown` never matches.

## Risks
The commit check runs once, at startup. The static server reads files on every request, so an in-place app update (macOS `.app` swap, the Windows updater) while `dev3 remote` runs makes that old server serve the new build's UI until it restarts. Re-reading the sidecar would not catch it: the new app rewrites the sidecar only when it next starts. A real guard needs a commit marker inside the bundle. Before this change that CLI served no UI at all.
An app version older than this change re-copies its CLI without rewriting the sidecar; the commit check turns that into "no UI found" instead of pairing a server with another build's UI. The file is additive under `~/.dev3.0/bin`; older versions ignore it.

## Alternatives considered
Hardcoding Windows install paths (`%LOCALAPPDATA%\Programs\dev-3.0`, the updater's `%LOCALAPPDATA%\{identifier}\{channel}\app`) — breaks on any custom install dir. Copying the whole UI next to the CLI — duplicates ~100 MB on every app start.
