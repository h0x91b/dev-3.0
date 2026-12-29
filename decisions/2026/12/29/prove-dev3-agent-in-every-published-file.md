# Every published file proves dev3 Agent before it goes out

## Context

The CLI tarball, which Homebrew's formula and the updater of `dev3 remote` also install, shipped without `dist/harness`
and without the model proxy. On its first screen a click on an AI failed with "The harness runtime is not in this build".
The release stayed green because `scripts/verify-packaged-harness.ts` started only the desktop archive.

## Investigation

- The two bundles were compared file by file on Canary of 2026-12-29. Beyond parts only a window needs (Electrobun's
  runtime, the macOS dylibs, freeze diagnostics) and files compiled into the CLI (changelog, sounds), the tarball lacked
  three things: `harness/`, `bifrost/` and `native-host-image/`.
- 1.69.1's updater moves every top-level entry of the new tarball into place, so a new folder needs no change there. The
  Homebrew formula named the entries it installs, and silently left out any other.
- `dev3 remote` never started the model proxy at boot and never stopped it: with the binary shipped, it outlived the
  server and kept the user's provider keys in memory.
- A DMG and the Linux installer carry the update archive byte for byte.

## Decision

- `scripts/create-cli-tarball.sh` packs `dist/harness` and `bifrost/`, and refuses to pack without them. `build-cli.ts`
  leaves both folders empty with a green build when their source is absent.
- The formula installs everything in the tarball (`Dir["*"]`), not a list.
- `headless-entry.ts` starts the proxy as the desktop app does and stops it on every exit, a self-update's included.
- `scripts/verify-packaged-harness.ts` takes the folder a platform uploads and proves every file in it; a kind it does not
  know fails. A disk image or installer passes when its payload is byte for byte an archive proven in the same run. For a
  CLI tarball `scripts/verify-cli-tarball.ts` starts its own `dev3 remote` in a throwaway home, opens the first screen's
  sign-in, finishes a turn against a stand-in model, sends a request through the proxy, and checks that nothing outlives a stop.

## Risks

- The tarball grows by more than half, nearly all of it the proxy.
- The proxy downloads its model datasheets on a first boot, so the proof needs that host. The app's own four attempts cover a
  short outage; a long one fails the release, as `smoke-bifrost.ts` already does.
- The native terminal backend still does not work in this build: its host image is not packed. tmux is the default there.

## Alternatives considered

- Checking that the files exist: they can be there and not start, and the next missing part would pass again.
- Downloading the engine or the proxy at first use: a second supply path to pin and sign, and no agent while offline.
