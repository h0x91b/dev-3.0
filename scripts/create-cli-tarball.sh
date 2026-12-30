#!/bin/bash
set -euo pipefail

# Creates a self-contained CLI tarball that can be extracted anywhere and run
# directly: `tar xzf dev3-cli-<os>-<arch>.tar.gz && ./dev3 remote`.
#
# Usage: ./scripts/create-cli-tarball.sh <os> <arch>
#   os:   macos or linux
#   arch: arm64 or x64
#
# Inputs:
#   ./dist/dev3                      — produced by `bun run build:cli`
#   ./dist/index.html, ./dist/assets — produced by `bunx vite build`
#   ./dist/workers, ./dist/harness   — produced by `bun run build:cli`
#   ./dist/bifrost                   — staged by `bun run build:cli` after `bun scripts/fetch-bifrost.ts`
#
# Output: ./artifacts-<os>-<arch>/dev3-cli-<os>-<arch>.tar.gz
#
# Layout inside the tarball (extracts into the current dir):
#   ./dev3                ← compiled CLI + headless server (one binary)
#   ./dist/index.html     ← UI entry
#   ./dist/assets/...     ← UI assets
#   ./dist/sw.js, ...     ← Vite public assets (Web Push, manifest, icons)
#   ./dist/workers/...    ← worker-thread bundles (daily cleanup, handoff, clonefile)
#   ./dist/harness/...    ← dev3 Agent's engine: the pi SDK, its workers and wasm
#   ./bifrost/...         ← model proxy of the model catalog, with its license notice
#   ./artifact-template/  ← canonical dev3 HTML artifact starter
#   ./tmux/tmux           ← bundled self-contained tmux (macOS only)
#   ./mesh/...            ← P2P mesh sidecar (not in stable builds for now)
#   ./tmux/licenses/...   ← third-party license notices for the bundled tmux

OS="${1:?Usage: $0 <os> <arch> (os: macos|linux, arch: arm64|x64)}"
ARCH="${2:?Usage: $0 <os> <arch> (os: macos|linux, arch: arm64|x64)}"
OUT_DIR="./artifacts-${OS}-${ARCH}"
TARBALL="${OUT_DIR}/dev3-cli-${OS}-${ARCH}.tar.gz"
STAGE_DIR="$(mktemp -d)"
trap 'rm -rf "$STAGE_DIR"' EXIT

echo "=== Creating CLI tarball for ${OS}-${ARCH} ==="

if [ ! -f ./dist/dev3 ]; then
  echo "::error::dist/dev3 missing — run \`bun run build:cli\` first"
  ls -lh ./dist 2>/dev/null || true
  exit 1
fi

if [ ! -f ./dist/index.html ]; then
  echo "::error::dist/index.html missing — run \`bunx vite build\` first"
  ls -lh ./dist 2>/dev/null || true
  exit 1
fi

# The headless server loads its worker threads from dist/workers; without them the
# daily task-file cleanup never runs and the handoff falls back to the host thread.
if [ ! -f ./dist/workers/worktree-cleanup-worker.js ]; then
  echo "::error::dist/workers missing — run \`bun run build:cli\` first"
  ls -lh ./dist/workers 2>/dev/null || true
  exit 1
fi

# build:cli leaves these two empty, with a green build, when pi or the pinned proxy is absent.
# Keep in step with `copy` in electrobun.config.ts: what the desktop bundle gets, this one needs too.
for runtime in ./dist/harness/pi-sdk.js ./dist/harness/quickjs.wasm ./dist/bifrost/bifrost-http; do
  if [ ! -s "$runtime" ]; then
    echo "::error::$runtime missing: dev3 Agent or the model catalog would not work in this build. Run \`bun scripts/fetch-bifrost.ts\` and \`bun run build:cli\` first"
    exit 1
  fi
done

mkdir -p "$OUT_DIR" "$STAGE_DIR/dist"

cp ./dist/dev3 "$STAGE_DIR/dev3"
chmod 0755 "$STAGE_DIR/dev3"

cp ./dist/index.html "$STAGE_DIR/dist/"
[ -d ./dist/assets ] && cp -r ./dist/assets "$STAGE_DIR/dist/assets"
# Use the public directory as the inventory, but ship Vite's built copies.
# Missing assets must fail packaging instead of becoming the SPA HTML at runtime.
# Keep in step with publicAssetCopyEntries() in electrobun.config.ts (desktop bundle).
shopt -s nullglob
for asset in ./src/mainview/public/*; do
  name="$(basename "$asset")"
  if [ ! -e "./dist/$name" ]; then
    echo "::error::dist/$name missing — run \`bunx vite build\` first"
    exit 1
  fi
  cp -R "./dist/$name" "$STAGE_DIR/dist/$name"
done
shopt -u nullglob
cp -r ./dist/workers "$STAGE_DIR/dist/workers"
cp -r ./dist/harness "$STAGE_DIR/dist/harness"
cp -r ./dist/bifrost "$STAGE_DIR/bifrost"
chmod 0755 "$STAGE_DIR/bifrost/bifrost-http"
cp -r ./src/assets/artifact-template "$STAGE_DIR/artifact-template"

# macOS tarballs MUST carry the bundled tmux (decisions/2026/07/16/bundle-tmux-macos.md) — brew-less and
# CLT-less machines have no other way to get a working tmux. Hard gate so a
# release can never silently ship without it. Linux keeps keg/PATH resolution.
if [ "$OS" = "macos" ]; then
  if [ ! -f ./dist/tmux/tmux ]; then
    echo "::error::dist/tmux/tmux missing — run \`bash scripts/build-bundled-tmux.sh\` before packaging macOS CLI artifacts"
    ls -lh ./dist/tmux 2>/dev/null || true
    exit 1
  fi
  cp -r ./dist/tmux "$STAGE_DIR/tmux"
  chmod 0755 "$STAGE_DIR/tmux/tmux"
fi

# The P2P mesh sidecar, in the builds that have one (scripts/build-mesh-sidecar.ts).
if [ -f ./dist/mesh/mesh.bundle ]; then
  cp -r ./dist/mesh "$STAGE_DIR/mesh"
fi

# Pack contents (no leading ./dev3-cli/ wrapper — extracts straight into CWD).
# Plain `tar czf` — works on both GNU tar (Linux) and BSD tar (macOS).
# We deliberately don't use --sort=name / --mtime / --owner / --group: they're
# GNU-only and macOS runners ship BSD tar. The Formula updater hashes the same
# tarball it just produced, so per-run reproducibility doesn't matter here.
tar -C "$STAGE_DIR" -czf "$TARBALL" .

ls -lh "$TARBALL"
echo "SHA-256: $(shasum -a 256 "$TARBALL" | awk '{print $1}')"
