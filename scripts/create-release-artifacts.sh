#!/bin/bash
set -euo pipefail

# Creates release artifacts for a given OS, architecture and update channel.
# Usage: ./scripts/create-release-artifacts.sh <os> <arch> <channel>
#   os:      macos, linux or win
#   arch:    arm64 or x64
#   channel: stable or canary (must match the `electrobun build --env=` used)
# Outputs artifacts to ./artifacts-<os>-<arch>/
#
# Expects:
#   - ./artifacts/ to hold what a SUCCESSFUL `electrobun build` leaves there. Nothing is ever
#     recovered from a failed build: its archive skipped the DMG notarization and postPackage.
#   - `bun` on PATH (used only for JSON parsing, any arch works)
#
# This script is the SINGLE WRITER of the published `<prefix>-update.json`: it
# rewrites Electrobun's manifest wholesale, adding os/arch/changelog plus the `sha`
# and `buildOrder` fields the channel logic needs. A second writer would let the feed
# disagree with itself.

OS="${1:?Usage: $0 <os> <arch> <channel> (os: macos|linux|win, arch: arm64|x64, channel: stable|canary)}"
ARCH="${2:?Usage: $0 <os> <arch> <channel> (os: macos|linux|win, arch: arm64|x64, channel: stable|canary)}"
# OS IS VALIDATED, and `win` is the whole reason. It is the token getPlatformPrefix() in
# src/bun/updater.ts builds the feed URL from, so `windows` — the obvious thing to type, and
# what every runner label and workflow filename says — would produce a perfectly well-formed
# `canary-windows-x64-update.json` that no client ever asks for, with the run green and the
# bucket looking populated. Before this guard the unknown OS just fell into the linux branch.
if [ "$OS" != "macos" ] && [ "$OS" != "linux" ] && [ "$OS" != "win" ]; then
  echo "::error::unknown os '${OS}' (expected macos|linux|win). This token names electrobun's build folder AND the published manifest key the in-app updater fetches (getPlatformPrefix in src/bun/updater.ts) — Windows is 'win', never 'windows'."
  exit 1
fi
# CHANNEL is REQUIRED and deliberately NOT defaulted. A default would let a future
# caller publish canary artifacts into the stable feed — every filename here is
# prefixed with it — and nothing would go red, because a missing argument would read
# as a valid choice.
CHANNEL="${3:?missing <channel> argument (stable|canary). Refusing to guess: the channel prefixes every artifact name and the update manifest, so guessing it would publish one channel build into the other channel feed.}"
if [ "$CHANNEL" != "stable" ] && [ "$CHANNEL" != "canary" ]; then
  echo "::error::unknown channel '${CHANNEL}' (expected stable|canary). The channel must match the \`electrobun build --env=\` that produced ./build/, or the artifact names will not match what the updater fetches."
  exit 1
fi
APP_NAME="dev-3.0"
# Electrobun suffixes the app file name on every channel except stable
# (api/shared/naming.ts getAppFileName), and the Updater builds its download URL from
# that name via version.json. Get this wrong and the tarball is published under a name
# no client asks for.
if [ "$CHANNEL" = "stable" ]; then
  APP_FILE_NAME="${APP_NAME}"
else
  APP_FILE_NAME="${APP_NAME}-${CHANNEL}"
fi
BUILD_DIR="./build/${CHANNEL}-${OS}-${ARCH}"
PLATFORM_PREFIX="${CHANNEL}-${OS}-${ARCH}"
OUTPUT_DIR="./artifacts-${OS}-${ARCH}"

# Identity and ordering for the manifest. `sha` says WHICH COMMIT (the hourly canary
# workflow compares it against main to decide whether to build at all); `buildOrder`
# says WHICH BUILD IS NEWER (clients on canary compare it, because the canary
# version string carries a +canary.<sha> suffix that semver silently parses away).
# `buildOrder` is monotonic ONLY because main is squash-merged: linear history, +1 per
# merge. That is a property of how this repo lands PRs, not of git. See
# decisions/2026/08/06/extract-reusable-release-build-workflows.md.
BUILD_SHA=$(git rev-parse HEAD 2>/dev/null || echo "unknown")
BUILD_ORDER=$(git rev-list --count HEAD 2>/dev/null || echo "0")
SHORT_SHA="${BUILD_SHA:0:8}"
echo "Manifest identity: sha=${BUILD_SHA} buildOrder=${BUILD_ORDER}"

# THE PUBLISHED VERSION IS NOT ALWAYS THE BUNDLE'S VERSION, AND CANARY IS WHY.
#
# Canary builds from `main` with no tag, so every one of them reports the last RELEASE's
# version: the user is offered "v1.42.3", the popover says "what's new in v1.42.3", and a
# build off main is wearing a stable release's name. The `+canary.<sha>` suffix is what
# tells the two apart, and THIS IS ITS ONLY PRODUCER — `canaryDisplayVersion()` shipped
# with a unit test and no caller, so the suffix existed in the tests and never in the feed.
#
# It is computed from the shared helper, not re-spelled here, because the app parses it
# back with the inverse function in the same module.
#
# IT MUST NEVER ENTER version.json: `dev3 doctor` compares the bundle version with the CLI
# version by STRING EQUALITY, so a suffixed bundle reports a spurious mismatch on every
# canary install. Nothing here can — that file is electrobun's and is already sealed inside
# the tarball by the time this script runs.
publish_version() {
  if [ "$CHANNEL" != "canary" ]; then
    echo "$1"
    return
  fi
  # Values go through the ENVIRONMENT, never string-interpolated into the -e source.
  #
  # NO ABSOLUTE PATH IS EVER HANDED TO BUN, AND WINDOWS IS WHY. This step runs under Git
  # Bash, whose `pwd` speaks MSYS (`/d/a/dev-3.0/...`); bun on native Windows resolves only
  # `D:\a\dev-3.0\...`. The same directory, two dialects — so an interpolated
  # `$(cd "$(dirname "$0")/.." && pwd)/src/shared/update-channel.ts` died with
  # `Cannot find module '/d/a/...'` on the FIRST win-x64 build (run 31789301294). macOS and
  # Linux never saw it because there the two dialects are the same string.
  # Instead the subshell cd's to the repo root — bash's own cd understands both dialects,
  # and the child bun inherits a cwd already in the platform's native form — and the module
  # is addressed RELATIVE to that cwd, which is what `bun -e` resolves against. The cd is
  # still script-relative, not cwd-relative: the release jobs run from the repo root, the
  # tests run this from a temp dir.
  (
    cd "$(dirname "$0")/.." || exit 1
    BUNDLE_VERSION="$1" SHORT_SHA="$SHORT_SHA" bun -e "
      const { canaryDisplayVersion } = await import('./src/shared/update-channel.ts');
      console.log(canaryDisplayVersion(process.env.BUNDLE_VERSION, process.env.SHORT_SHA));
    "
  )
}

# THE CHEAP HALF OF THE CHANNEL CHECK, and it runs on every path.
# electrobun names its build folder after the channel, so `./build/dev-*` existing while
# `./build/<channel>-*` does not is the exact fingerprint of a SILENT degradation: it gates
# `--env` on an allowlist and falls back to "dev" outside it, without failing. This check
# EARNED ITS KEEP: it is what caught `--env=unstable` degrading on every single run, while
# three guards asserting a vendored patch stayed green — they described a source file the
# build never executes. Without it the degradation surfaces later as "build failed before
# tarring", which sends the operator to debug the wrong thing.
if [ ! -d "$BUILD_DIR" ] && [ -d "./build/dev-${OS}-${ARCH}" ]; then
  echo "::error::expected ${BUILD_DIR} but found ./build/dev-${OS}-${ARCH} — electrobun REJECTED --env=${CHANNEL} and silently fell back to a dev build."
  echo "::error::'${CHANNEL}' is not in electrobun's --env allowlist on the installed version. Fix: check that allowlist in the installed dependency (do NOT patch its src/cli/index.ts — the CLI that runs is a compiled binary downloaded by bin/electrobun.cjs, so that file is never executed), and publish only channels it admits natively."
  exit 1
fi

if [ "$OS" = "macos" ]; then
  TAR_ZST_NAME="${APP_FILE_NAME}.app.tar.zst"
else
  TAR_ZST_NAME="${APP_FILE_NAME}.tar.zst"
fi

echo "=== Creating ${OS}-${ARCH} release artifacts ==="
echo "BUILD_DIR: ${BUILD_DIR}"
echo "OUTPUT_DIR: ${OUTPUT_DIR}"

mkdir -p "$OUTPUT_DIR"

# Compact "what's new" payload embedded into update.json for the update popover.
# build-update-changelog.ts prints `null` on any failure, so this is never fatal
# and an absent changelog just omits the popover's what's-new section.
CHANGELOG_JSON=$(bun scripts/build-update-changelog.ts 2>/dev/null || echo 'null')
echo "Update changelog payload: ${CHANGELOG_JSON}"

# find_artifact <description> <find args...>: the one file, or a failure naming what is missing.
find_artifact() {
  local WHAT="$1"
  shift
  local FOUND=""
  [ -d ./artifacts ] && FOUND=$(find ./artifacts "$@" | head -1)
  if [ -z "$FOUND" ]; then
    echo "::error::electrobun left no ${WHAT} in ./artifacts, so the build did not finish. The real error is in the electrobun build step above." >&2
    find ./build ./artifacts -maxdepth 3 -type f >&2 2>/dev/null || true
    return 1
  fi
  echo "$FOUND"
}

EBUN_TAR_ZST=$(find_artifact "update archive (*.tar.zst)" -name "*.tar.zst" ! -name "*Setup*")
EBUN_UPDATE=$(find_artifact "update manifest (*-update.json)" -name "*-update.json")
if [ "$OS" = "macos" ]; then
  EBUN_DMG=$(find_artifact "notarized disk image (*.dmg)" -name "*.dmg")
  cp "$EBUN_DMG" "${OUTPUT_DIR}/${PLATFORM_PREFIX}-${APP_NAME}.dmg"
elif [ "$OS" = "linux" ]; then
  EBUN_SETUP_TGZ=$(find_artifact "installer (*Setup*.tar.gz)" -name "*Setup*.tar.gz")
  cp "$EBUN_SETUP_TGZ" "${OUTPUT_DIR}/${PLATFORM_PREFIX}-${APP_FILE_NAME}Setup.tar.gz"
fi
cp "$EBUN_TAR_ZST" "${OUTPUT_DIR}/${PLATFORM_PREFIX}-${TAR_ZST_NAME}"

HASH=$(bun -e "const j=await Bun.file('${EBUN_UPDATE}').json();console.log(j.hash)")
VERSION=$(bun -e "const j=await Bun.file('${EBUN_UPDATE}').json();console.log(j.version)")
PUBLISH_VERSION=$(publish_version "$VERSION")
echo "Bundle hash: $HASH, version: $VERSION, published as: $PUBLISH_VERSION"

echo "{\"version\":\"${PUBLISH_VERSION}\",\"hash\":\"${HASH}\",\"os\":\"${OS}\",\"arch\":\"${ARCH}\",\"sha\":\"${BUILD_SHA}\",\"buildOrder\":${BUILD_ORDER},\"changelog\":${CHANGELOG_JSON}}" \
  > "${OUTPUT_DIR}/${PLATFORM_PREFIX}-update.json"

# Clean Electrobun's output dir to avoid confusion for next build phase
rm -rf ./artifacts

echo "Final artifacts for ${OS}-${ARCH}:"
ls -lh "${OUTPUT_DIR}/"
