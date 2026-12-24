# The pi harness chunk: esbuild, six adjustments, and pi 1.7.0

## Context

The own-harness design (`decisions/2026/12/09/own-harness-design.md`, D1) bundles the pi SDK as a separate chunk that
only the harness worker imports, so users who never enable the harness pay bytes on disk and nothing else. The S0 spike
(<seq:2786>) proved that in the packaged app but found that a plain bundle of pi does not work outside its own
`node_modules`. H2a ships the chunk for real, so its build rules need a record.

## Investigation

Every adjustment below was a failure observed in the packaged app by S0 on pi 1.3.0, then re-run on pi 1.7.0 for H2a
(2026-12-12): the S0 probe inside the packaged dev build, cold, warm and ad hoc hardened-runtime signed, all passed (turn,
resume, a TypeScript extension, codemode, a 2600 px image, abort, 200 turns, terminate). The contract tests in
`src/bun/harness/__tests__/harness-contract.test.ts` run the same build of the chunk in CI.

| Adjustment (`scripts/build-harness-chunk.ts`) | Failure without it |
|---|---|
| esbuild, not `bun build` | Bun 1.3.14 emits an undeclared `Type2` for pi-ai's `Type` re-export in 5 of 6 builds; extensions importing `Type` fail to load |
| Not rolldown (vite) either | Evaluates pi's lazy modules eagerly: +66 MB to +250 MB footprint at load |
| `external: ["undici", "node-fetch"]` | npm undici crashes at import under Bun; Bun's built-ins take over |
| `// @bun` first line | Bun re-transpiles the 12 MB file on the first import after each install: +270 MB footprint, +220 ms |
| `__dirname`/`__filename` → `import.meta.dirname`/`filename` | `// @bun` skips the transpiler that supplies them; photon cannot find its wasm, images are dropped |
| codemode worker from a file, not a `data:` URL (string patch, asserted to match once) | Bun cannot start a ~100 KB `data:` worker (`NameTooLong`) |
| `image-resize-worker.js` shipped next to the chunk | pi resizes in-process and photon's ~300 MB stays in the harness worker |
| `quickjs.wasm` copied, set through `setEmbeddedQuickJSWasmPath` (deep import in `pi-entry.ts`) | No `node_modules` to resolve `quickjs-wasi/quickjs.wasm` from |
| `harness/package.json` with pi's name, version and `piConfig` | pi walks up for a package.json: it found dev3's own (wrong `VERSION`), or none (`0.0.0`, which breaks D2's version ledger) |
| `registerBunOAuthFlows` re-exported from `pi-entry.ts` and called by the worker after the import (H4d, 2026-12-12) | pi-ai loads each OAuth flow by a variable `import()` of a file next to it, which the chunk does not have: every account sign-in, and every OAuth token refresh in a turn, failed with `Cannot find module …/anthropic.js`. API keys were unaffected, which is why turns on key-based accounts passed |
| `sanitizeSurrogates` returns well-formed text before its regex (string patch, asserted to match once; 2026-12-24) | Bun interprets that regex, because of its look-behind: 2.2 to 2.8 ms per 100,000 characters, over every message of every request. It was 21 % of the worker's CPU at 100 chats. `isWellFormed()` takes about 0.01 ms and is false exactly when the regex would remove something |

## Decision

- **pi 1.7.0** (`@earendil-works/pi-coding-agent`, exact pin; released 2026-11-27, 15 days old, tarball served by the
  mirror) and **esbuild 0.28.2** (exact, dev). The lockfile is scrubbed of mirror URLs.
- The chunk is built by `scripts/build-harness-chunk.ts`, called from `scripts/build-cli.ts`, into `dist/harness/`,
  which `electrobun.config.ts` copies to the app's `harness/`. An absent pi builds an empty dir and the runner answers
  `chunk-missing`.
- Only `src/bun/workers/harness-worker.ts` imports the chunk, by path, on the first turn. `harness-import-boundary.test.ts`
  fails on any other value import of pi, `pi-entry.ts` or the chunk; `harness-runner-gate.test.ts` proves no worker is
  spawned while `experimentalOwnHarness` is off.
- Measured on the packaged dev build: +15.2 MB on disk (236 → 252 MB). Idle footprint 25 s after launch, three launches
  each, alternating: `main` 143 / 142 / 131 MB, this build 143 / 129 / 129 MB, so no change while unused.
- Probe on 1.7.0, cold / warm / signed footprint of the app process: pi loaded + 1 turn 205 / 217 / 216 MB, after 200
  more turns 331 / 286 / 287 MB, 5 s after `terminate()` 152 / 152 / 155 MB. 36–41 ms per turn. The signed copy stayed
  valid. S0's 1.3.0 numbers were 179–185, 267–269 and 149–154 MB.

## Risks

- The three string patches and the deep import depend on pi's dist layout; each asserts it matched, so a pi upgrade that
  moves them fails the build instead of shipping a broken chunk.
- Every user carries the 15 MB, harness on or off (accepted in D1).
- Developer ID signing and notarization stay untested here (no credentials by design); the chunk adds no Mach-O.

## Alternatives considered

- `patchedDependencies` for the `sanitizeSurrogates` patch: its key names one pi-ai version, and pi-ai is not a direct
  dependency, so an upgrade could leave the patch behind without a word. The chunk's own build stops instead.
- `bun build --target=bun`: non-deterministically broken (above).
- Shipping pi's `node_modules` tree: 148 MB for no gain.
- Downloading pi on first enable: a second update channel that fails offline and behind this machine's registry.
- Staying on pi 1.3.0 (S0's version): 1.7.0 is past the two-week rule, removes pi's install telemetry outright, and
  passed the same probe.
