# About reads runtime versions from the build and the live binary

## Context
The About dialog lists the Bun, Electrobun and tmux versions the server runs. A hand-kept list goes stale on the first upgrade, so every value must come from what actually runs.

## Decision
- Bun: `Bun.version` at runtime. It is the Bun the process runs: Electrobun's bundled Bun in the app, the compile-time Bun in the CLI tarball.
- Electrobun: `BUILD_ELECTROBUN_VERSION` in `build-info.generated.ts`, which `scripts/generate-build-info.ts` reads from `node_modules/electrobun/package.json`. Headless `dev3 remote` omits it, because it runs no Electrobun shell.
- tmux: `tmux -V` of the binary the app selected (`tmux.probeVersion(tmux.binaryPath())`), probed each time About opens.

## Alternatives considered
`import pkg from "electrobun/package.json"` works under Bun's runtime and bundler, but Electrobun's `exports` map does not export `./package.json`, so tsc and vite (vitest) reject it. Relying on Bun ignoring the map would break on any resolver that honours it.

## Trade-off
The Electrobun value is fixed when build-info is generated. Every build script and `bun run dev` regenerate it; `bun run lint` only creates the file when it is missing, so an older generated file fails type-checking until the next dev or build run, the same as when `UPDATES_DISABLED` was added.
